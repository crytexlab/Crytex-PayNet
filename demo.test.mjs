import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createPublicKey} from 'node:crypto';
import {readFileSync, existsSync} from 'node:fs';
import {inspect, verifyEpoch} from './paynet.mjs';

test('catalog demo bills three initial observations and two changes across a thousand checks', () => {
  const result = spawnSync(process.execPath, ['demo.mjs', '--json', '--legacy'],
    {cwd: import.meta.dirname, encoding: 'utf8', timeout: 60000});
  assert.equal(result.status, 0, result.stderr);
  const stats = JSON.parse(result.stdout);
  assert.deepEqual(stats, {checks: 1000, paidChecks: 3, paidLines: 5, freeChecks: 997,
    total: 5000, balances: {agent: 5000, alpha: 1800, beta: 1800, gamma: 900, platform: 500}});
});

for (const fixture of ['vector.json', 'wctx-vector.json']) {
  test(fixture + ' verifies without seller or buyer private keys', () => {
    const path = new URL('./' + fixture, import.meta.url);
    assert.ok(existsSync(path), 'publish a reference exchange');
    const {terms, keys, exchanges, holders, distribution} = JSON.parse(readFileSync(path, 'utf8'));
    const load = id => {
      assert.equal(keys[id].d, undefined);
      return createPublicKey({key: keys[id], format: 'jwk'});
    };
    const network = {terms, gateway: load('gateway'), buyers: {agent: load('agent')},
      sources: {alpha: load('alpha'), beta: load('beta'), gamma: load('gamma')}};
    let state, pool = 0;
    const costs = [];
    for (const {request, response, now} of exchanges) {
      const result = inspect(network, request, response.receipt, state, now);
      assert.ok(result.fresh);
      state = result.state;
      costs.push(result.receipt.total);
      pool += result.receipt.holderFee ?? 0;
    }
    assert.deepEqual(costs, [3000, 0, 1000]);
    assert.equal(state.values.alpha.priceKop, 119900);
    if (fixture === 'wctx-vector.json') {
      assert.equal(pool, 200);
      assert.deepEqual(verifyEpoch(network, holders, distribution, pool).payouts, {north:120,east:60,west:20});
    }
  });
}
