import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync, randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {spawnSync} from 'node:child_process';
import * as p from './paynet.mjs';

const now = 1800000001;
const accounts = {north: 6, east: 3, west: 1};
const [gateway, bot, shop] = Array.from({length: 3}, () => generateKeyPairSync('ed25519'));
function setup(t, holders = accounts) {
  assert.equal(typeof p.snapshotId, 'function', 'the signed price must pin the CTX snapshot');
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const net = {
    gateway: gateway.publicKey, sources: {shop: shop.publicKey}, buyers: {bot: bot.publicKey},
    terms: {service:'paynet', sku:'SSD-1', sources:['shop'], unit:'wCTX', price:1000, fee:100,
      holderFee:50, snapshot:p.snapshotId(holders)}
  };
  const make = h => new p.Gateway(db, net, gateway.privateKey, {bot:5000}, h);
  const g = make(holders);
  const request = (previous=null, maxTotal=1000) => p.authorize(net, g.quote(now),
    {buyer:'bot', id:randomUUID(), previous, maxTotal, minFresh:1, maxAge:10}, bot.privateKey, now);
  const sample = at => ({shop:p.seal('observation',
    {source:'shop', sku:'SSD-1', priceKop:500, available:true, at}, shop.privateKey)});
  return {db, net, g, make, request, sample};
}

test('a purchased change funds the holder pool once and the receipt exposes both portions', t => {
  const {net,g,request,sample} = setup(t);
  const order = request();
  const token = g.execute(order,sample(now),now);
  const {receipt,state} = p.inspect(net,order,token,undefined,now);
  assert.deepEqual([receipt.total,receipt.fee,receipt.holderFee,receipt.platformFee],[1000,100,50,50]);
  assert.equal(g.execute(order,{},now+1),token);
  const free = request(state.head,0);
  const unchanged = p.inspect(net,free,g.execute(free,sample(now+2),now+2),state,now+2).receipt;
  assert.deepEqual([unchanged.total,unchanged.holderFee,unchanged.platformFee],[0,0,0]);
  assert.deepEqual(['bot','shop','platform','ctx_pool'].map(k=>g.balance(k)),[4000,900,50,50]);
  const fake = p.seal('receipt',{...receipt,holderFee:49,platformFee:51},gateway.privateKey);
  assert.throws(()=>p.inspect(net,order,fake,undefined,now),/bad_receipt/);
});

test('closing a snapshot pays CTX holders in wCTX, survives restart and keeps old orders recoverable', t => {
  const {net,g,make,request,sample} = setup(t);
  const order = request(), token = g.execute(order,sample(now),now);
  const previous = p.inspect(net,order,token,undefined,now).state.head;
  const distribution = g.closeEpoch();
  const statement = p.verifyEpoch(net,accounts,distribution,50);
  assert.deepEqual(statement.payouts,{east:15,north:30,west:5});
  const again = make(accounts);
  assert.equal(again.closeEpoch(),distribution);
  assert.equal(again.execute(order,{},now+99),token);
  assert.throws(()=>again.execute(request(previous),sample(now+1),now+1),/epoch_closed/);
  assert.deepEqual(['ctx_pool','east','north','west'].map(k=>again.balance(k)),[0,15,30,5]);
  assert.throws(()=>p.verifyEpoch(net,accounts,distribution,51),/bad_distribution/);
  const wrong = p.seal('distribution',{...statement,payouts:{east:16,north:29,west:5}},gateway.privateKey);
  assert.throws(()=>p.verifyEpoch(net,accounts,wrong,50),/bad_distribution/);
});

test('failed close restores the pool and all holder balances', t => {
  const {db,g,request,sample} = setup(t);
  g.execute(request(),sample(now),now);
  db.exec("CREATE TRIGGER freeze BEFORE UPDATE ON accounts WHEN NEW.name='west' BEGIN SELECT RAISE(ABORT,'frozen'); END");
  assert.throws(()=>g.closeEpoch(),/frozen/);
  assert.deepEqual(['ctx_pool','east','north','west'].map(k=>g.balance(k)),[50,0,0,0]);
  db.exec('DROP TRIGGER freeze');
  g.closeEpoch();
  assert.equal(g.balance('north'),30);
});

test('largest remainder is stable across input order and balances beyond a safe product', () => {
  assert.equal(typeof p.allocate, 'function', 'must conserve integer micro units');
  assert.deepEqual(p.allocate(2,{z:1,c:1,a:1}), {a:1,c:1,z:0});
  assert.deepEqual(p.allocate(0,accounts), {east:0,north:0,west:0});
  assert.deepEqual(p.allocate(999999999,{tiny:1,big:9007199254740991}),{big:999999999,tiny:0});
  assert.deepEqual(p.allocate(5,{a:1,b:2}),{a:2,b:3});
  for (const bad of [{},{a:0},{a:-1},{a:0.1},{a:'10'}, {platform:5},{ctx_pool:1}]) {
    assert.throws(()=>p.allocate(20,bad),/bad_snapshot/);
  }
  assert.throws(()=>p.allocate(-1,accounts),/bad_pool/);
});

test('snapshot is bound to the terms and cannot overlap with a trading account', t => {
  const {make,net} = setup(t);
  assert.equal(p.snapshotId({west:1,north:6,east:3}),net.terms.snapshot);
  assert.throws(()=>make({east:10}),/wrong_snapshot/);
  assert.throws(()=>setup(t,{shop:1}),/account_collision/);
  const bad = {...net,terms:{...net.terms,holderFee:101}};
  assert.throws(()=>new p.Gateway(null,bad,gateway.privateKey,{},accounts),/bad_registry/);
});

test('a declined request creates no holder rewards and an empty epoch pays zero', t => {
  const {g,request,sample,net} = setup(t);
  assert.throws(()=>g.execute(request(null,999),sample(now),now),/over_budget/);
  assert.equal(g.balance('ctx_pool'),0);
  assert.deepEqual(p.verifyEpoch(net,accounts,g.closeEpoch(),0).payouts,{east:0,north:0,west:0});
});

test('default demo accounts for every micro-wCTX over 1000 checks', () => {
  const r = spawnSync(process.execPath,['demo.mjs','--json'],{cwd:import.meta.dirname,encoding:'utf8',timeout:60000});
  assert.equal(r.status,0,r.stderr);
  const stats = JSON.parse(r.stdout);
  assert.equal(stats.unit,'wCTX');
  assert.equal(stats.total,5000);
  assert.equal(stats.holderFees,250);
  assert.equal(stats.freeChecks,997);
  assert.deepEqual(stats.balances,{agent:5000,alpha:1800,beta:1800,gamma:900,platform:250,
    ctx_pool:0,north:150,east:75,west:25});
});
