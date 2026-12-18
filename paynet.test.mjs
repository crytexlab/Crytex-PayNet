import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync, randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import * as pn from './paynet.mjs';

const now = 1800000000;
const terms = {
  service: 'sandbox', sku: 'SSD-1', sources: ['alpha', 'beta', 'gamma'],
  unit: 'uTEST', price: 1000, fee: 100
};
const pair = () => generateKeyPairSync('ed25519');
const keys = {gateway: pair(), bot: pair(), other: pair(), alpha: pair(), beta: pair(), gamma: pair()};
const network = {
  terms, gateway: keys.gateway.publicKey,
  buyers: {bot: keys.bot.publicKey, other: keys.other.publicKey},
  sources: Object.fromEntries(terms.sources.map(s => [s, keys[s].publicKey]))
};
function setup(t, funds = 10000) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const gateway = new pn.Gateway(db, network, keys.gateway.privateKey, {bot: funds, other: 5000});
  return {db, gateway};
}

test('discovery offers a verifiable tariff before the buyer spends anything', t => {
  const {gateway} = setup(t);
  assert.equal(typeof gateway.quote, 'function', 'must provide signed catalog terms');
  const offer = pn.open('quote', gateway.quote(now), network.gateway);
  assert.deepEqual(offer, {...terms, issued: now, expires: now + 60});
  assert.equal(gateway.balance('bot'), 10000);
  assert.equal(gateway.balance('alpha'), 0);
});

function observation(source, change = {}, signer = source) {
  return pn.seal('observation', {
    source, sku: 'SSD-1', at: now, priceKop: 125000, available: true, ...change
  }, keys[signer].privateKey);
}
function feeds(at = now) {
  return Object.fromEntries(terms.sources.map(s => [s, observation(s, {at})]));
}
function request(gateway, overrides = {}, time = now) {
  const limits = {buyer: 'bot', id: randomUUID(), previous: null, maxTotal: 3000,
    minFresh: 2, maxAge: 10, ...overrides};
  return pn.authorize(network, gateway.quote(time), limits, keys[limits.buyer].privateKey, time);
}
function purchase(gateway, input, data, time, state) {
  const token = gateway.execute(input, data, time);
  return pn.inspect(network, input, token, state, time);
}
const fails = (code, fn) => assert.throws(fn, {message: code});

test('first purchase credits every eligible owner and the platform exactly once', t => {
  const {gateway: g} = setup(t);
  const id = randomUUID();
  const result = purchase(g, request(g, {id}), feeds(), now);
  assert.equal(result.receipt.total, 3000);
  assert.equal(result.receipt.fee, 300);
  assert.deepEqual(result.receipt.lines.map(l => [l.source, l.credit]),
    [['alpha', 900], ['beta', 900], ['gamma', 900]]);
  assert.equal(result.state.head, id);
  assert.equal(result.state.values.beta.priceKop, 125000);
  assert.deepEqual(['bot', 'alpha', 'beta', 'gamma', 'platform'].map(x => g.balance(x)),
    [7000, 900, 900, 900, 300]);
});

test('a fresh timestamp alone is free, a changed price or availability costs one unit each', t => {
  const {gateway: g} = setup(t);
  const {state} = purchase(g, request(g), feeds(), now);
  const next = {previous: state.head};
  const same = purchase(g, request(g, {...next, maxTotal: 0}), feeds(now + 2), now + 2, state);
  assert.equal(same.receipt.total, 0);
  assert.equal(same.state.head, state.head);
  const data = feeds(now + 3);
  data.alpha = observation('alpha', {at: now + 3, priceKop: 124999});
  data.gamma = observation('gamma', {at: now + 3, available: false});
  const update = purchase(g, request(g, next), data, now + 3, same.state);
  assert.equal(update.receipt.total, 2000);
  assert.deepEqual(update.receipt.lines.map(l => l.credit), [900, 0, 900]);
  assert.equal(g.balance('bot'), 5000);
  assert.equal(g.balance('platform'), 500);
});

test('missing, old, future, wrong SKU, forged and malformed feeds cannot meet quorum', t => {
  const {gateway: g} = setup(t);
  const input = request(g);
  for (const beta of [null, observation('beta', {at: now - 11}), observation('beta', {at: now + 1}),
    observation('beta', {sku: 'SSD-2'}), observation('beta', {}, 'gamma'), observation('alpha'),
    observation('beta', {priceKop: 0.1}), observation('beta', {available: 'yes'}), 'broken']) {
    fails('not_enough_fresh', () => g.execute(input, {alpha: observation('alpha'), beta}, now));
  }
  assert.equal(g.balance('bot'), 10000);
  const result = purchase(g, input, {alpha: observation('alpha'), beta: observation('beta', {at: now - 10})}, now);
  assert.equal(result.receipt.total, 2000);
  assert.equal(g.balance('gamma'), 0);
});

test('one valid key cannot be counted twice or credited as buyer', t => {
  const {db} = setup(t);
  for (const beta of [network.sources.alpha, network.buyers.bot]) {
    const bad = {...network, sources: {...network.sources, beta}};
    fails('bad_registry', () => new pn.Gateway(db, bad, keys.gateway.privateKey, {bot: 5, other: 1}));
  }
});

test('budget and wallet are hard limits, failed attempts leave no partial credits or state', t => {
  const {gateway: g} = setup(t, 2500);
  fails('over_budget', () => g.execute(request(g, {maxTotal: 2999}), feeds(), now));
  fails('insufficient_funds', () => g.execute(request(g), feeds(), now));
  assert.equal(g.balance('alpha'), 0);
  assert.equal(g.balance('platform'), 0);
  const {receipt} = purchase(g, request(g), {...feeds(), gamma: null}, now);
  assert.equal(receipt.total, 2000);
  assert.equal(g.balance('bot'), 500);
});

test('identical retry returns original receipt, changed order under same ID conflicts, stale head cannot spend', t => {
  const {gateway: g} = setup(t);
  const id = randomUUID(), input = request(g, {id});
  const original = g.execute(input, feeds(), now);
  assert.equal(g.execute(input, {}, now + 1), original);
  fails('id_conflict', () => g.execute(request(g, {id, maxTotal: 0}), feeds(), now));
  fails('head_conflict', () => g.execute(request(g), feeds(), now));
  assert.equal(g.balance('bot'), 7000);
  const other = purchase(g, request(g, {buyer: 'other', id}), feeds(), now);
  assert.equal(other.receipt.total, 3000);
  assert.equal(g.balance('other'), 2000);
});

test('free checks are idempotent and signed samples cannot roll back the latest accepted time', t => {
  const {gateway: g} = setup(t);
  const {state} = purchase(g, request(g), feeds(), now);
  const options = {previous: state.head, minFresh: 3};
  const free = request(g, options);
  const receipt = g.execute(free, feeds(now + 2), now + 2);
  assert.equal(g.execute(free, feeds(), now + 3), receipt);
  for (const at of [now + 1, now + 2]) {
    const data = {...feeds(now + 3), alpha: observation('alpha', {at, priceKop: 9})};
    fails('not_enough_fresh', () => g.execute(request(g, options), data, now + 3));
  }
  assert.equal(g.balance('bot'), 7000);
});

test('buyer rejects unapproved tariffs and all parties reject expired or substituted quotes', t => {
  const {gateway: g} = setup(t);
  const input = request(g);
  const limits = {buyer: 'bot', id: randomUUID(), previous: null, maxTotal: 3000, minFresh: 2, maxAge: 10};
  const changed = pn.seal('quote', {...terms, fee: 999, issued: now, expires: now + 60}, keys.gateway.privateKey);
  fails('unapproved_terms', () => pn.authorize(network, changed, limits, keys.bot.privateKey, now));
  fails('expired_quote', () => g.execute(input, feeds(now + 60), now + 60));
  fails('wrong_quote', () => g.execute({...input, quote: g.quote(now + 1)}, feeds(), now + 1));
  assert.equal(g.balance('bot'), 10000);
});

test('forged orders and invalid spending policies cannot debit the buyer', t => {
  const {gateway: g} = setup(t);
  const input = request(g);
  const fields = pn.open('order', input.order, network.buyers.bot);
  const forged = pn.seal('order', fields, keys.other.privateKey);
  fails('bad_signature', () => g.execute({...input, order: forged}, feeds(), now));
  for (const bad of [{maxTotal: -1}, {maxTotal: 0.5}, {maxTotal: '3000'}, {minFresh: 0},
    {minFresh: 4}, {maxAge: 601}, {id: 'bad'}, {previous: 22}, {unknown: true}]) {
    const order = pn.seal('order', {...fields, ...bad}, keys.bot.privateKey);
    fails('bad_order', () => g.execute({...input, order}, feeds(), now));
  }
  assert.equal(g.balance('bot'), 10000);
});

test('client independently checks credits, seller evidence and order binding in a signed receipt', t => {
  const {gateway: g} = setup(t);
  const input = request(g);
  const receipt = pn.open('receipt', g.execute(input, feeds(), now), network.gateway);
  for (const modify of [
    r => r.total++, r => r.fee++, r => r.lines[1].credit++, r => r.lines.push(r.lines[0]),
    r => r.lines[0].proof = observation('beta'), r => r.orderHash = 'wrong'
  ]) {
    const bad = structuredClone(receipt);
    modify(bad);
    const token = pn.seal('receipt', bad, keys.gateway.privateKey);
    fails('bad_receipt', () => pn.inspect(network, input, token, undefined, now));
  }
});

test('database failure rolls back the debit, credits, head and retry key together', t => {
  const {db, gateway: g} = setup(t);
  db.exec("CREATE TRIGGER stop BEFORE UPDATE ON accounts WHEN NEW.name='gamma' BEGIN SELECT RAISE(ABORT,'offline'); END");
  const input = request(g);
  assert.throws(() => g.execute(input, feeds(), now), /offline/);
  assert.equal(g.balance('bot'), 10000);
  assert.equal(g.balance('alpha'), 0);
  db.exec('DROP TRIGGER stop');
  assert.equal(purchase(g, input, feeds(), now).receipt.total, 3000);
  assert.equal(g.balance('bot'), 7000);
});

test('restart and quote expiry allow recovery of a lost receipt but never a new debit', t => {
  const {db, gateway: g} = setup(t);
  const input = request(g);
  const paid = g.execute(input, feeds(), now);
  const restarted = new pn.Gateway(db, network, keys.gateway.privateKey, {bot: 10000, other: 5000});
  assert.equal(restarted.execute(input, {}, now + 90), paid);
  const recovered = pn.inspect(network, input, paid, undefined, now + 90);
  assert.equal(recovered.fresh, false);
  assert.equal(restarted.balance('bot'), 7000);
  const next = request(restarted, {previous: recovered.state.head}, now + 90);
  assert.equal(purchase(restarted, next, feeds(now + 90), now + 90, recovered.state).receipt.total, 0);
});

test('wrong signing key or another SKU cannot silently reuse the same ledger', t => {
  const {db} = setup(t);
  const initial = {bot: 1, other: 2};
  fails('bad_signing_key', () => new pn.Gateway(db, network, keys.bot.privateKey, initial));
  const other = {...network, terms: {...terms, sku: 'SSD-2'}};
  fails('wrong_ledger', () => new pn.Gateway(db, other, keys.gateway.privateKey, initial));
});

test('concurrent HTTP retries charge once, with a different order rejected until resynced', async t => {
  const {gateway: g} = setup(t);
  assert.equal(typeof pn.listen, 'function', 'must expose the catalog over HTTP');
  const app = await pn.listen(g, () => feeds(), () => now);
  t.after(() => app.close());
  const challenge = await fetch(app.url);
  assert.equal(challenge.status, 402);
  assert.equal(challenge.headers.get('cache-control'), 'no-store');
  const {quote} = await challenge.json();
  assert.equal(quote, g.quote(now));
  const input = request(g);
  const post = body => fetch(app.url, {method: 'POST', headers: {'Content-Type': 'application/json'}, body});
  const replies = await Promise.all(Array.from({length: 8}, () => post(JSON.stringify(input))));
  assert.ok(replies.every(r => r.status === 200));
  const tokens = await Promise.all(replies.map(async r => (await r.json()).receipt));
  assert.equal(new Set(tokens).size, 1);
  assert.equal(pn.inspect(network, input, tokens[0], undefined, now).receipt.total, 3000);
  assert.equal((await post(JSON.stringify(request(g)))).status, 409);
  assert.equal((await post('{')).status, 400);
  assert.equal((await post('x'.repeat(10000))).status, 413);
  assert.equal((await fetch(app.url, {method:'POST', body:'abc'})).status, 415);
  assert.equal((await fetch(app.url + '?sku=other')).status, 404);
  assert.equal(g.balance('bot'), 7000);
});
