// Crytex PayNet · PAYNET Change 0.1 + the wCTX sandbox profile
import {sign, verify, createHash, createPublicKey} from 'node:crypto';
import {createServer} from 'node:http';
import {isDeepStrictEqual as equal} from 'node:util';

export class Fault extends Error {
  constructor(code, status = 400) {
    super(code);
    this.status = status;
  }
}
function check(condition, code, status) {
  if (!condition) throw new Fault(code, status);
}
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const header = kind => encode({alg: 'Ed25519', typ: 'paynet-change-0.1+' + kind});
const integer = (x, min, max) => Number.isSafeInteger(x) && x >= min && x <= max;

export function seal(kind, value, privateKey) {
  const input = header(kind) + '.' + encode(value);
  return input + '.' + sign(null, Buffer.from(input), privateKey).toString('base64url');
}

export function open(kind, token, publicKey) {
  check(typeof token === 'string' && token.length <= 32768, 'bad_token');
  const [h, p, s, ...rest] = token.split('.');
  check(!rest.length && h === header(kind) && p && s?.length === 86, 'bad_token');
  const sig = Buffer.from(s, 'base64url');
  check(publicKey?.asymmetricKeyType === 'ed25519' && sig.toString('base64url') === s &&
    verify(null, Buffer.from(h + '.' + p), publicKey, sig), 'bad_signature', 401);
  let value;
  try { value = JSON.parse(Buffer.from(p, 'base64url').toString('utf8')); }
  catch { throw new Fault('bad_payload'); }
  check(value && typeof value === 'object' && !Array.isArray(value) && encode(value) === p, 'bad_payload');
  return value;
}

const sha256 = text => createHash('sha256').update(text).digest('hex');
const name = s => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/.test(s);
const uuid = s => typeof s === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(s);
const timestamp = t => integer(t, 1, 9999999999);
const fields = (obj, list) => obj && typeof obj === 'object' &&
  equal(Object.keys(obj).sort(), list.split(' ').sort());

// Snapshot weights are positive integer CTX units, never floating point token amounts.
function weights(owners) {
  check(owners && Object.getPrototypeOf(owners) === Object.prototype, 'bad_snapshot');
  const ids = Object.keys(owners).sort();
  check(integer(ids.length, 1, 128) && ids.every(id =>
    name(id) && !['ctx_pool', 'platform'].includes(id) &&
    integer(owners[id], 1, Number.MAX_SAFE_INTEGER)), 'bad_snapshot');
  return ids.map(id => [id, owners[id]]);
}

export function snapshotId(owners) {
  return sha256(JSON.stringify(weights(owners)));
}

// Largest remainder at epoch close avoids rounding each micropayment separately.
export function allocate(pool, owners) {
  check(integer(pool, 0, Number.MAX_SAFE_INTEGER), 'bad_pool');
  const entries = weights(owners);
  const sum = entries.reduce((acc, [, value]) => acc + BigInt(value), 0n);
  let left = pool;
  const rows = entries.map(([id, value]) => {
    const n = BigInt(pool) * BigInt(value);
    const amount = Number(n / sum);
    left -= amount;
    return {id, amount, remainder: n % sum};
  });
  // Stable sort preserves ASCII account order on equal remainders.
  const ranked = [...rows].sort((a,b) => Number(b.remainder - a.remainder));
  for (let i = 0; i < left; i++) ranked[i].amount++;
  return Object.fromEntries(rows.map(row => [row.id, row.amount]));
}

function distribution(terms, owners, pool) {
  const {service, sku, snapshot, unit} = terms;
  check(unit === 'wCTX' && snapshotId(owners) === snapshot, 'wrong_snapshot');
  return {service, sku, snapshot, unit, pool, payouts: allocate(pool, owners)};
}

export function verifyEpoch(network, owners, token, expectedPool) {
  registry(network);
  const statement = open('distribution', token, network.gateway);
  check(equal(statement, distribution(network.terms, owners, expectedPool)), 'bad_distribution');
  return statement;
}

function registry({terms, gateway, sources, buyers}) {
  const {service, sku, unit, price, fee} = terms;
  const ids = [...terms.sources, ...Object.keys(buyers), 'platform'];
  const keys = [gateway, ...terms.sources.map(s => sources[s]), ...Object.values(buyers)];
  const base = 'service sku sources price fee unit';
  if (unit === 'wCTX') {
    ids.push('ctx_pool');
    check(fields(terms, base + ' holderFee snapshot') && integer(terms.holderFee, 1, fee) &&
      typeof terms.snapshot === 'string' && /^[a-f0-9]{64}$/.test(terms.snapshot), 'bad_registry');
  } else {
    check(unit === 'uTEST' && fields(terms, base), 'bad_registry');
  }
  check(name(service) && name(sku) && Array.isArray(terms.sources) &&
    integer(price, 1, 10000000) && integer(fee, 0, price - 1) &&
    integer(terms.sources.length, 1, 8) && equal([...terms.sources].sort(), terms.sources) &&
    ids.every(name) && new Set(ids).size === ids.length &&
    keys.every(k => k?.type === 'public' && k.asymmetricKeyType === 'ed25519') &&
    new Set(keys.map(k => k.export({format: 'jwk'}).x)).size === keys.length, 'bad_registry');
}

function checkQuote(network, quote, now, recovery = false) {
  const q = open('quote', quote, network.gateway);
  const {issued, expires, ...terms} = q;
  check(equal(terms, network.terms), 'unapproved_terms', 403);
  check(timestamp(issued) && expires === issued + 60 && timestamp(now) &&
    issued <= now && (recovery || now < expires), 'expired_quote', 409);
  return q;
}

function checkOrder(o, buyer, count, quote) {
  check(fields(o, 'buyer id previous maxTotal minFresh maxAge quoteHash') &&
    o.buyer === buyer && uuid(o.id) && (o.previous === null || uuid(o.previous)) &&
    integer(o.maxTotal, 0, 1000000000) && integer(o.minFresh, 1, count) &&
    integer(o.maxAge, 0, 600), 'bad_order');
  check(o.quoteHash === sha256(quote), 'wrong_quote', 409);
}

export function authorize(network, quote, limits, privateKey, now) {
  registry(network);
  const q = checkQuote(network, quote, now);
  const order = {...limits, quoteHash: sha256(quote)};
  checkOrder(order, limits.buyer, q.sources.length, quote);
  return {buyer: limits.buyer, quote, order: seal('order', order, privateKey)};
}

function authenticate(network, input, now) {
  check(fields(input, 'buyer quote order'), 'bad_request');
  const {buyer, quote, order} = input;
  check(name(buyer) && Object.hasOwn(network.buyers, buyer), 'unknown_buyer', 401);
  const q = checkQuote(network, quote, now, true);
  const o = open('order', order, network.buyers[buyer]);
  checkOrder(o, buyer, q.sources.length, quote);
  return {q, o, orderHash: sha256(order)};
}

const empty = () => ({head: null, values: {}});

// Pure pricing rule shared by the gateway and the buyer's receipt verifier.
function evaluate(network, {q, o, orderHash}, samples, prior, at) {
  check(o.previous === prior.head, 'head_conflict', 409);
  const values = {...prior.values};
  const lines = [];
  let total = 0, fee = 0;
  for (const source of q.sources) {
    const proof = samples[source];
    let x;
    try { x = open('observation', proof, network.sources[source]); }
    catch (e) {
      if (e instanceof Fault) continue;
      throw e;
    }
    if (!fields(x, 'source sku at priceKop available') || x.source !== source ||
      x.sku !== q.sku || !timestamp(x.at) || x.at > at || at - x.at > o.maxAge ||
      !integer(x.priceKop, 1, 1000000000) || typeof x.available !== 'boolean') continue;
    const prev = Object.hasOwn(values, source) ? values[source] : null;
    const changed = !prev || x.priceKop !== prev.priceKop || x.available !== prev.available;
    if (prev && (x.at < prev.at || (x.at === prev.at && changed))) continue;
    values[source] = x;
    lines.push({source, proof, credit: changed ? q.price - q.fee : 0});
    if (changed) {
      total += q.price;
      fee += q.fee;
    }
  }
  check(lines.length >= o.minFresh, 'not_enough_fresh', 503);
  check(total <= o.maxTotal, 'over_budget', 409);
  const head = total ? o.id : prior.head;
  const receipt = {orderHash, at, lines, fee, total, head};
  if (q.unit === 'wCTX') {
    receipt.holderFee = (total / q.price) * q.holderFee;
    receipt.platformFee = fee - receipt.holderFee;
  }
  return {state: {head, values}, receipt};
}

export function inspect(network, input, token, prior = empty(), now) {
  registry(network);
  const auth = authenticate(network, input, now);
  const receipt = open('receipt', token, network.gateway);
  const {at, lines} = receipt;
  check(timestamp(at) && at >= auth.q.issued && at < auth.q.expires && at <= now && Array.isArray(lines) &&
    lines.length <= auth.q.sources.length, 'bad_receipt');
  const samples = Object.create(null);
  for (const line of lines) {
    check(name(line?.source), 'bad_receipt');
    samples[line.source] = line.proof;
  }
  let result;
  try { result = evaluate(network, auth, samples, prior, at); }
  catch (e) {
    if (e instanceof Fault) throw new Fault('bad_receipt');
    throw e;
  }
  check(equal(result.receipt, receipt), 'bad_receipt');
  // A retry can recover accounting state without making old observations current.
  result.fresh = lines.every(l => now - result.state.values[l.source].at <= auth.o.maxAge);
  return result;
}

export class Gateway {
  constructor(db, network, signingKey, initial, holders) {
    registry(network);
    if (network.terms.unit === 'wCTX') {
      check(snapshotId(holders) === network.terms.snapshot, 'wrong_snapshot');
      check(Object.keys(holders).every(id =>
        !Object.hasOwn(network.buyers, id) && !network.terms.sources.includes(id)), 'account_collision');
      this.holders = Object.freeze({...holders});
    }
    check(signingKey?.type === 'private' && createPublicKey(signingKey).equals(network.gateway), 'bad_signing_key');
    this.db = db;
    this.network = Object.freeze({...network, buyers: Object.freeze({...network.buyers}),
      sources: Object.freeze({...network.sources}), terms: Object.freeze({...network.terms,
        sources: Object.freeze([...network.terms.sources])})});
    this.key = signingKey;
    db.exec(`CREATE TABLE IF NOT EXISTS config (id INTEGER PRIMARY KEY, digest TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS settlement (id INTEGER PRIMARY KEY, statement TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS accounts (
      name TEXT PRIMARY KEY, balance INTEGER NOT NULL CHECK(balance BETWEEN 0 AND 9007199254740991)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS snapshots (
      buyer TEXT PRIMARY KEY, snapshot TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS orders (
      buyer TEXT NOT NULL, id TEXT NOT NULL, digest TEXT NOT NULL,
      receipt TEXT NOT NULL, PRIMARY KEY (buyer, id)
    ) STRICT;`);
    const pinned = keys => Object.keys(keys).sort().map(id => [id, keys[id].export({format:'jwk'}).x]);
    const {service, sku, unit, price, fee, sources} = network.terms;
    const digest = sha256(JSON.stringify([service, sku, unit, price, fee, sources,
      network.gateway.export({format:'jwk'}).x, pinned(network.buyers), pinned(network.sources),
      ...(this.holders ? [network.terms.holderFee, network.terms.snapshot] : [])]));
    db.prepare('INSERT OR IGNORE INTO config VALUES (1, ?)').run(digest);
    check(db.prepare('SELECT digest FROM config WHERE id=1').get().digest === digest, 'wrong_ledger');
    const add = db.prepare('INSERT OR IGNORE INTO accounts VALUES (?, ?)');
    for (const id of Object.keys(network.buyers)) {
      check(integer(initial[id], 0, 1_000_000_000), 'bad_balance');
      add.run(id, initial[id]);
    }
    for (const id of [...network.terms.sources, 'platform']) add.run(id, 0);
    if (this.holders) {
      for (const id of ['ctx_pool', ...Object.keys(this.holders)]) add.run(id, 0);
    }
  }

  quote(now) {
    return seal('quote', {...this.network.terms, issued: now, expires: now + 60}, this.key);
  }

  execute(input, samples, now) {
    const auth = authenticate(this.network, input, now);
    const {buyer, id} = auth.o;
    const db = this.db;
    db.exec('BEGIN IMMEDIATE');
    try {
      const cached = db.prepare('SELECT digest, receipt FROM orders WHERE buyer=? AND id=?').get(buyer, id);
      if (cached) {
        check(cached.digest === auth.orderHash, 'id_conflict', 409);
        db.exec('COMMIT');
        return cached.receipt;
      }
      check(now < auth.q.expires, 'expired_quote', 409);
      if (this.holders) check(!db.prepare('SELECT id FROM settlement WHERE id=1').get(), 'epoch_closed', 409);
      const row = db.prepare('SELECT snapshot FROM snapshots WHERE buyer=?').get(buyer);
      const prior = row ? JSON.parse(row.snapshot) : empty();
      const data = typeof samples === 'function' ? samples() : samples;
      const {state, receipt} = evaluate(this.network, auth, data, prior, now);
      const token = seal('receipt', receipt, this.key);
      if (receipt.total) {
        check(this.balance(buyer) >= receipt.total, 'insufficient_funds', 409);
        const post = db.prepare('UPDATE accounts SET balance = balance + ? WHERE name=?');
        check(post.run(-receipt.total, buyer).changes === 1, 'account_missing', 500);
        for (const {credit, source} of receipt.lines) {
          if (credit) check(post.run(credit, source).changes === 1, 'account_missing', 500);
        }
        if (this.holders) {
          check(post.run(receipt.holderFee, 'ctx_pool').changes === 1, 'account_missing', 500);
        }
        check(post.run(receipt.platformFee ?? receipt.fee, 'platform').changes === 1, 'account_missing', 500);
      }
      db.prepare('INSERT OR REPLACE INTO snapshots VALUES (?, ?)').run(buyer, JSON.stringify(state));
      db.prepare('INSERT INTO orders VALUES (?, ?, ?, ?)').run(buyer, id, auth.orderHash, token);
      db.exec('COMMIT');
      return token;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }

  // Operator-only local operation. A ledger covers exactly one pinned snapshot.
  closeEpoch() {
    check(this.holders, 'no_holder_profile');
    const db = this.db;
    db.exec('BEGIN IMMEDIATE');
    try {
      const existing = db.prepare('SELECT statement FROM settlement WHERE id=1').get();
      if (existing) {
        db.exec('COMMIT');
        return existing.statement;
      }
      const result = distribution(this.network.terms, this.holders, this.balance('ctx_pool'));
      const statement = seal('distribution', result, this.key);
      const post = db.prepare('UPDATE accounts SET balance = balance + ? WHERE name=?');
      check(post.run(-result.pool, 'ctx_pool').changes === 1, 'account_missing', 500);
      for (const [id, credit] of Object.entries(result.payouts)) {
        if (credit) check(post.run(credit, id).changes === 1, 'account_missing', 500);
      }
      db.prepare('INSERT INTO settlement VALUES (1, ?)').run(statement);
      db.exec('COMMIT');
      return statement;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }

  balance(id) {
    return this.db.prepare('SELECT balance FROM accounts WHERE name = ?').get(id).balance;
  }
}

// Only a local sandbox. readSamples reads a synchronous snapshot from the seller cache.
export async function listen(gateway, readSamples, clock = () => Math.floor(Date.now() / 1000)) {
  const path = '/pn/0.1/catalog/' + gateway.network.terms.sku;
  const server = createServer({requestTimeout: 5000, headersTimeout: 5000}, async (req, res) => {
    const send = (status, data) => {
      res.writeHead(status, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
      res.end(JSON.stringify(data));
    };
    try {
      check(req.url === path, 'not_found', 404);
      if (req.method === 'GET') return send(402, {quote: gateway.quote(clock())});
      check(req.method === 'POST', 'method', 405);
      check(req.headers['content-type'] === 'application/json', 'media_type', 415);
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 8192) return send(413, {error: 'too_large'});
        chunks.push(chunk);
      }
      let input;
      try { input = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(chunks))); }
      catch { throw new Fault('bad_json'); }
      const receipt = gateway.execute(input, readSamples, clock());
      send(200, {receipt});
    } catch (e) {
      if (e instanceof Fault) send(e.status, {error: e.message});
      else send(500, {error: 'internal'});
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const url = 'http://127.0.0.1:' + server.address().port + path;
  return {url, close: () => new Promise(resolve => server.close(resolve))};
}
