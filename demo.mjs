import {generateKeyPairSync, randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {Gateway, authorize, inspect, listen, seal, snapshotId, verifyEpoch} from './paynet.mjs';

const legacy = process.argv.includes('--legacy');
const holders = {north: 600, east: 300, west: 100};
const vector = process.argv.includes('--vector');
const json = process.argv.includes('--json');
const log = (...args) => { if (!vector && !json) console.log(...args); };
const terms = {
  service: legacy ? 'sandbox' : 'crytex-demo-01', sku: 'SSD-1', sources: ['alpha', 'beta', 'gamma'],
  price: 1000, fee: 100,
  ...(legacy ? {unit: 'uTEST'} : {unit: 'wCTX', holderFee: 50, snapshot: snapshotId(holders)})
};

// Separate test identities. Only the simulator holds every private key.
const identities = ['gateway', 'agent', ...terms.sources];
const pairs = Object.fromEntries(identities.map(id => [id, generateKeyPairSync('ed25519')]));
const network = {
  terms, gateway: pairs.gateway.publicKey, buyers: {agent: pairs.agent.publicKey},
  sources: Object.fromEntries(terms.sources.map(s => [s, pairs[s].publicKey]))
};
const db = new DatabaseSync(':memory:');
const gateway = new Gateway(db, network, pairs.gateway.privateKey, {agent: 10000}, legacy ? undefined : holders);
const unit = legacy ? 'uTEST' : 'µwCTX';
let tick = 1;
const clock = () => 1800000000 + tick;
function observations() {
  const prices = {alpha: tick >= 250 ? 119900 : 125000, beta: 126000, gamma: 128000};
  return Object.fromEntries(terms.sources.map(source => [source, seal('observation', {
    source, sku: terms.sku, at: clock(), priceKop: prices[source],
    available: !(source === 'beta' && tick >= 800)
  }, pairs[source].privateKey)]));
}
const app = await listen(gateway, observations, clock);
const exchanges = [];
const stats = {checks: 0, paidChecks: 0, paidLines: 0, freeChecks: 0, total: 0};
try {
  if (!legacy) Object.assign(stats, {unit: terms.unit, holderFees: 0});
  log('Crytex PayNet  /  Local simulation  /  No real funds');
  log('SSD-1  ·  3 stores  ·  budget 3000 ' + unit + ' per check  ·  2 fresh sources required');
  let state;
  const ticks = vector ? [1, 2, 250] : Array.from({length: 1000}, (_, i) => i + 1);
  for (tick of ticks) {
    const offer = await fetch(app.url, {redirect: 'error'});
    if (offer.status !== 402) throw new Error('Expected HTTP 402');
    const {quote} = await offer.json();
    const request = authorize(network, quote, {
      buyer: 'agent', id: randomUUID(), previous: state?.head ?? null,
      maxTotal: 3000, minFresh: 2, maxAge: 10
    }, pairs.agent.privateKey, clock());
    const reply = await fetch(app.url, {method: 'POST', redirect: 'error',
      headers: {'Content-Type': 'application/json'}, body: JSON.stringify(request)});
    const response = await reply.json();
    if (reply.status !== 200) throw new Error(response.error);
    const result = inspect(network, request, response.receipt, state, clock());
    if (!result.fresh) throw new Error('Expired observations');
    state = result.state;
    const paid = result.receipt.lines.filter(l => l.credit > 0);
    const cost = result.receipt.total;
    stats.checks++;
    stats.paidLines += paid.length;
    stats.total += cost;
    if (!legacy) stats.holderFees += result.receipt.holderFee;
    if (cost) stats.paidChecks++;
    else stats.freeChecks++;
    if (vector) exchanges.push({now: clock(), request, response});
    if (cost || tick === 2) {
      const events = {1: 'first reading from all three stores', 2: 'no change',
        250: 'alpha lowers the price', 800: 'beta sells out'};
      log('#' + String(tick).padEnd(5) + events[tick].padEnd(40) + cost + ' ' + unit);
    }
  }
  const settlement = {};
  const ids = ['agent', ...terms.sources, 'platform'];
  if (!legacy) {
    settlement.holders = holders;
    settlement.distribution = gateway.closeEpoch();
    verifyEpoch(network, holders, settlement.distribution, stats.holderFees);
    ids.push('ctx_pool', ...Object.keys(holders));
  }
  stats.balances = Object.fromEntries(ids.map(id => [id, gateway.balance(id)]));
  if (vector) {
    const keys = Object.fromEntries(identities.map(id => [id, pairs[id].publicKey.export({format:'jwk'})]));
    console.log(JSON.stringify({terms, keys, exchanges, ...settlement}, null, 2));
  } else if (json) {
    console.log(JSON.stringify(stats));
  } else {
    log('\nChecks', stats.checks, ' / free', stats.freeChecks, ' / paid', stats.paidChecks);
    log('Paid observations', stats.paidLines, ' / total spent', stats.total, unit);
    log('Publishers', stats.total - stats.balances.platform - (stats.holderFees ?? 0), unit);
    log('Platform', stats.balances.platform, unit);
    if (!legacy) {
      log('CTX holders', stats.holderFees, unit, ' / verified distribution');
      for (const id of Object.keys(holders)) log('  ' + id.padEnd(10), stats.balances[id], unit);
    }
  }
} finally {
  await app.close();
  db.close();
}
