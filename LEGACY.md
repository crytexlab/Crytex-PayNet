# PAYNET Change 0.1 · Base profile

[Overview](README.md) · [Protocol](SPEC.md) · [wCTX fee sharing](WCTX.md)

The original experiment asks how much it costs to keep a catalog current when most checks return the same information. It uses fictional uTEST units and sends the full fee to the platform. The default [wCTX profile](WCTX.md) splits that fee between CTX holders and operations.

## Reproduce the baseline

Run these commands at the root of the repository with Node.js 24. The demo uses a loopback HTTP server, temporary keys, an in-memory SQLite ledger and simulated time. It requires no additional packages or external payments.

```sh
node demo.mjs --legacy
node demo.mjs --legacy --json
node demo.mjs --legacy --vector
node --test
```

The JSON command reports balances. The vector command produces three signed exchanges using newly generated test identities. Only public keys are exported. The [fixed fixture](vector.json) is available for other implementations.

| Check | Event | Charge in uTEST |
| ---: | --- | ---: |
| 1 | Three stores report their first price and availability | 3,000 |
| 2–249 | Only the observation times change | 0 |
| 250 | Alpha lowers its price | 1,000 |
| 251–799 | Prices and availability remain the same | 0 |
| 800 | Beta runs out of stock | 1,000 |
| 801–1,000 | No further changes | 0 |
| **Total** | **Five billable observations in three orders** | **5,000** |

The buyer starts with 10,000 uTEST and keeps 5,000. The three stores receive 1,800, 1,800 and 900. The platform receives a 500-unit fee. These units have no redemption value.

## What the experiment measures

The buyer specifies a budget, a freshness window and a minimum number of sources. The gateway rejects an entire order if too few valid sources respond. Both parties can calculate the price from the buyer's previous observations. A new request ID alone never makes old data billable.

[x402](https://docs.x402.org/introduction) documents [spending caps](https://docs.x402.org/schemes/upto), [safe retries](https://docs.x402.org/extensions/payment-identifier) and [signed offers and receipts](https://docs.x402.org/extensions/offer-receipt). PayNet defines its own messages for pricing changes at each source. An external settlement adapter would need to coordinate reservations, retries and recovery across both systems.

## Evaluate a pilot

1. Choose one time-sensitive product category and recruit two monitoring developers and three shops with first-party inventory data.
2. With publisher permission, measure seven days of checks, changes, missing observations, update latency and operating cost alongside the current workflow. Simulate billing during the trial.
3. Compare the buyer's cost per timely update with each publisher's revenue after expenses. Ask both parties to evaluate a specific tariff.
4. Check interoperability and recovery with two independent clients before choosing a payment provider or considering real settlement.

In this example the platform earns 500 uTEST across 1,000 checks. If its average cost exceeds 0.5 uTEST per check, the fee cannot cover it. Compare polling with push notifications and evaluate rate limits. Watch for artificial price oscillations that could inflate charges.

This prototype has no external wallet, withdrawals or live payments. Keep the demo local and review security, dispute handling and applicable requirements before a live pilot.
