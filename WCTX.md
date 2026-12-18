# How wCTX fees reach CTX holders

[Overview](README.md) · [Wire format](SPEC.md) · [Run the simulation](demo.mjs) · [Русский](README.ru.md)

**Proposal.** CTX holders would receive a share of the protocol fee from every paid observation. Crytex PayNet demonstrates this rule in a local accounting system with fictional holdings. This document describes the experiment. No live distribution, token sale or claim on future revenue is offered.

## Two units, two jobs

| | wCTX | CTX |
| --- | --- | --- |
| Role | Internal spend and accounting token | Weight in a holder snapshot |
| Changes during the demo | Agent spends, publishers and fee recipients receive credits | Balances stay fixed |
| Evidence | Quote, order, receipt and closing statement | Digest of the snapshot in the signed quote |

The simulation starts with **0.010000 wCTX** on the agent account. All other wCTX accounts start at zero. One wCTX equals 1,000,000 micro-wCTX. The prefix “w” denotes the internal working balance in this prototype. The code defines no wrap contract, reserve, exchange rate, redemption mechanism or bridge to CTX.

## A fee inside the price

For every new observation billed at 1,000 micro-wCTX, the gateway credits 900 to the publisher, places 50 in `ctx_pool` and credits 50 to protocol operations. The 100-unit fee is included in the original 1,000. Rejected orders, unchanged observations and duplicate executions add nothing.

| Demo event | Buyer spends | Publishers | CTX pool | Operations |
| --- | ---: | ---: | ---: | ---: |
| First three observations | 3,000 | 2,700 | 150 | 150 |
| Price change | 1,000 | 900 | 50 | 50 |
| Stock change | 1,000 | 900 | 50 | 50 |
| **Total in micro-wCTX** | **5,000** | **4,500** | **250** | **250** |

The 90/5/5 split is a sample tariff. A buyer accepts both the full fee and the amount earmarked for holders through the signed quote. The fee cannot increase that buyer’s spending cap.

## One snapshot per accounting period

Before the first purchase, the operator supplies a fictional set of CTX balances. The sandbox pins its hash, distinct account names and fee terms to the ledger. Individual purchases credit a pool so that a tiny payment never needs to be divided among all holders immediately.

At close, `Gateway.closeEpoch()` allocates the pool in a single transaction. The exact quota is the pool multiplied by an account’s CTX weight and divided by total CTX weight. The implementation uses integer arithmetic, credits each floor and assigns leftover micro-units in descending order of fractional remainder. Tied accounts go in ascending ASCII ID order.

| Demo holder | Snapshot CTX | Weight | Credit in micro-wCTX |
| --- | ---: | ---: | ---: |
| north | 600 | 60% | 150 |
| east | 300 | 30% | 75 |
| west | 100 | 10% | 25 |
| **Total** | **1,000** | **100%** | **250** |

The pool is now empty. Closing again returns the original signed statement. A new purchase on that ledger fails. Old orders remain recoverable. A new period needs a new service ID and ledger. Automatic rollover, balance carryover and a live CTX ownership feed remain outside this prototype.

## Verify the numbers

```sh
node demo.mjs --json
node --test wctx.test.mjs
```

[The short public fixture](wctx-vector.json) ends after the price change. It contains four paid observations, so the pool is 200 instead of 250. Its payouts are 120, 60 and 20. The [fixture test](demo.test.mjs) independently sums holder fees across the included receipts and passes that expected total to `verifyEpoch`.

The signed statement proves what the gateway reported. A verifier still needs a trustworthy snapshot and a complete receipt total. Nothing here proves that a public blockchain transferred funds.

## Questions before any live pilot

- Which balances qualify at the snapshot boundary, and how should custody and temporary borrowing be handled?
- Can an independent party reconcile receipts to the pool without exposing private purchases?
- What happens to refunds, dispute reserves and unclaimed fractional amounts?
- How should a publisher cover the cost of many unchanged checks and prevent artificial price oscillations?

These questions require a separate production design and review. Never submit wallet secrets, deposits or real customer records to this sandbox.
