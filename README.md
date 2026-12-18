![Crytex PayNet — Micropayments for AI agents, 1,000 checks and three charges in the sandbox](paynet.svg)

<p align="center">
  <a href="#run-it">Run the demo</a> &nbsp;·&nbsp;
  <a href="SPEC.md">Protocol</a> &nbsp;·&nbsp;
  <a href="WCTX.md">wCTX &amp; CTX holders</a> &nbsp;·&nbsp;
  <a href="wctx-vector.json">Signed example</a> &nbsp;·&nbsp;
  <a href="README.ru.md">Русский</a>
</p>

# Pay for what changed.

An AI agent watches three stores for an SSD. It checks 1,000 times. One store drops its price. Another sells out. **How many times should the agent pay?**

Crytex PayNet charges for the first reading from each publisher and for each subsequent change in price or availability. Checking the same facts again costs zero. Each publisher signs its data. Each buyer can recalculate the bill.

> **Research prototype** · The demo runs locally with simulated wCTX and a fictional CTX balance snapshot. No wallet, deposits, live transfers or real holder payouts.

## Follow one agent

| Check | What the agent learns | Billed sources | Cost |
| ---: | --- | ---: | ---: |
| 1 | First signed readings from three stores | 3 | 0.003 wCTX |
| 2 | Same prices, same stock, newer timestamps | 0 | 0 |
| 250 | Alpha lowers its price | 1 | 0.001 wCTX |
| 800 | Beta runs out of stock | 1 | 0.001 wCTX |
| **1,000 checks** | **997 free · 3 paid** | **5** | **0.005 wCTX** |

These are reproducible numbers from a fixed scenario. A busier market would produce a different bill.

## Who gets paid?

**wCTX** is the internal token for metering agent spend. **CTX** determines each holder’s share of the fee pool in the proposed model. The two balances serve different purposes. Spending wCTX never consumes CTX.

| Recipient | Example share of gross | After 1,000 checks |
| --- | ---: | ---: |
| Publishers that supplied new data | 90% | 0.004500 wCTX |
| **CTX holders** | **5%** | **0.000250 wCTX** |
| Protocol operations | 5% | 0.000250 wCTX |

The example tariff includes a 10% fee. Half goes to holders, half to operations. At the end of the accounting period, each holder receives a share of the accumulated wCTX proportional to their CTX in the opening snapshot. No paid changes means no fees to distribute. [See the exact arithmetic and assumptions →](WCTX.md)

## Run it

With **Node.js 24** and Git, run the following in a terminal. No packages or API keys are required.

```sh
git clone https://github.com/crytexlab/Crytex-PayNet.git
cd Crytex-PayNet
node demo.mjs
node --test
```

The simulator spins up a loopback HTTP gateway, generates temporary Ed25519 keys, verifies each receipt and closes the fee pool. All balances live in memory. Node may print an experimental SQLite warning.

| Command | Result |
| --- | --- |
| `node demo.mjs --json` | Full run, integer micro-wCTX balances |
| `node demo.mjs --vector` | Three signed exchanges and a distribution statement with fresh test keys |
| `node --test demo.test.mjs` | Check the published examples and the original demo |
| `node demo.mjs --legacy` | Original PAYNET Change 0.1 scenario in uTEST |

## One signed order, three limits

```js
const limits = {
  maxTotal: 3000,  // up to 0.003 wCTX including fees
  minFresh: 2,     // at least two distinct signed sources
  maxAge: 10       // at most ten seconds old
};
```

1. **Quote** · The gateway returns HTTP 402 with a signed price, publisher list and CTX snapshot digest.
2. **Authorize** · The buyer signs its limits, the quote hash and the ID of its last paid order.
3. **Compare** · The gateway checks publisher signatures and freshness. A timestamp alone cannot trigger a charge. An insufficient number of valid sources or a budget overrun cancels the whole purchase.
4. **Account** · A single SQLite transaction records the debit, publisher credits, fee split and signed receipt. Replaying a successful order returns the same receipt.
5. **Distribute** · The operator closes the period once. Anyone with the published test snapshot and expected pool total can check the signed allocation.

## Inspect the implementation

| Resource | What to look for |
| --- | --- |
| [Protocol specification](SPEC.md) | Message formats, signing rules, retries and trust model |
| [Fee design](WCTX.md) | Holder snapshots, rounding and settlement boundaries |
| [Gateway and client](paynet.mjs) | Price calculation, receipt checks and atomic accounting |
| [Runnable simulation](demo.mjs) | Agent, gateway and three publishers in one process |
| [Test vectors](wctx-vector.json) · [Base profile](vector.json) | Public keys and reproducible signed exchanges |
| [Core tests](paynet.test.mjs) · [Holder tests](wctx.test.mjs) | Concurrent retries, forged inputs, rollback and fee distribution |

### Where the model stops

A signature identifies who issued an observation. It cannot prove the item is on a real shelf. The gateway is trusted to maintain balances, provide the eligible sources and use the correct holder snapshot. This draft uses its own HTTP messages and has no x402 or blockchain settlement adapter.

### Help shape the next experiment

Publishers, how often does your data change relative to the number of reads? Agent developers, what evidence would you need before authorizing a paid refresh? [Open an issue](https://github.com/crytexlab/Crytex-PayNet/issues) with a small synthetic example. Please keep keys, wallet details and customer data out of reports.
