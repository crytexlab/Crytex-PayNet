# Crytex PayNet · change-based micropayment protocol

[Overview](README.md) · [wCTX accounting](WCTX.md) · [Base profile](LEGACY.md)

**Experimental draft.** PAYNET Change 0.1 defines the base exchange. The wCTX profile adds two signed tariff fields, two receipt fields and a closing statement. The two profiles share transport and signature formats. A client must reject an unknown profile. This is a separate application protocol with no x402 settlement adapter.

## 1. Trust and units

An agent, a gateway and each publisher have separate Ed25519 key pairs. Pin public keys, the gateway address, service, SKU, price, fee and eligible publishers out of band. The operator is trusted to maintain balances and an accurate source cache. The customer can recompute charges on the data returned. A receipt cannot prove that all available publishers were included.

A ledger covers one service, SKU, price schedule and key set. The wCTX profile further binds it to one CTX snapshot. Give every new period a unique service ID. Never reuse that identity for a second, unsynchronized ledger.

Amounts are integers. The wCTX profile uses **micro-wCTX** with a scale of 1,000,000. The legacy profile uses arbitrary `uTEST` units. Product prices use kopecks, separate from access charges. Names match `^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$`. Account roles are disjoint. Reserve `platform` and, for wCTX, `ctx_pool`. Times use Unix seconds. Issuance, observation and settlement times must be within 1–9,999,999,999.

## 2. Envelope

Each signed value uses [compact JWS](https://www.rfc-editor.org/rfc/rfc7515.html#section-3.1) with [Ed25519](https://www.rfc-editor.org/rfc/rfc9864.html). For a quote, the exact UTF-8 header is

```json
{"alg":"Ed25519","typ":"paynet-change-0.1+quote"}
```

The suffix is one of `quote`, `order`, `observation`, `receipt` or `distribution`. Use the correct role key for each. Encode header, payload and signature as unpadded base64url. Sign the ASCII header segment, a period and the payload segment. Append another period and the signature. Tokens are limited to 32,768 characters.

Signed JSON is compact UTF-8 with unique keys, no unknown fields, no escaped ASCII and unsigned decimal integers without leading zeroes, fractions or exponents. Key order is flexible in a payload. Verify the original bytes. Hash references use the lowercase hexadecimal SHA-256 digest of the entire compact JWS, including its signature. Public example keys are OKP JWKs with curve Ed25519.

## 3. Exchange

The demo uses loopback HTTP. Other environments require authenticated HTTPS without forwarding signed orders to redirects. Return JSON with `Cache-Control: no-store`. Use exactly the path `/pn/0.1/catalog/{sku}` without a query string.

### GET → 402

The body is `{"quote":"<gateway JWS>"}`. Discovery is free. The first decoded wCTX quote in [the reference fixture](wctx-vector.json) has these fields, displayed here with whitespace for readability.

```json
{
  "service": "crytex-demo-01",
  "sku": "SSD-1",
  "sources": ["alpha", "beta", "gamma"],
  "price": 1000,
  "fee": 100,
  "unit": "wCTX",
  "holderFee": 50,
  "snapshot": "5e6d4e3b336f3596bbd4442acc86fed310a109cbdc45591d55624b5e4971994e",
  "issued": 1800000001,
  "expires": 1800000061
}
```

Use 1–8 distinct sources in ascending ASCII order. Price per billable source is 1–10,000,000. The included fee ranges from zero to price minus one. For wCTX, `holderFee` ranges from 1 through `fee`, and `snapshot` is required. The base profile has `unit="uTEST"` and omits both additional fields. New purchases require `issued ≤ now < expires` and `expires = issued + 60`.

### POST → 200 or an error

Send `application/json` up to 8,192 bytes as `{"buyer":"agent","quote":"<gateway JWS>","order":"<buyer JWS>"}`. The untrusted buyer hint must match the signed identity. Check every quote field against the buyer's pinned terms before signing.

| Signed order field | Constraint |
| --- | --- |
| `buyer` | Registered buyer ID |
| `id` | Unique lowercase UUIDv4 |
| `previous` | Last paid order ID for this buyer or null initially |
| `maxTotal` | Total cap including fees, 0–1,000,000 |
| `minFresh` | 1 through number of approved sources |
| `maxAge` | 0–600 seconds inclusive |
| `quoteHash` | Digest of the exact quote |

The buyer keeps the original signed request and prior state until it verifies the response. Resolve an uncertain outcome with an exact retry before authorizing a replacement.

### Publisher evidence

Each publisher signs a single `observation`. The gateway reads one latest candidate per eligible source. Its delivery to the cache is outside this protocol.

```json
{"source":"alpha","sku":"SSD-1","at":1800000001,"priceKop":125000,"available":true}
```

Require matching source ID and SKU, integer `priceKop` between 1 and 1,000,000,000, and a boolean `available`.

## 4. Pricing and commit

After authentication and validation of fields, perform the following steps under one serializable transaction.

1. Look up `(buyer, id)`. An exact order digest match returns the stored receipt, even after expiry or close. A different digest gives `id_conflict`.
2. Reject a new purchase on an expired quote, closed epoch or mismatched `previous`.
3. Iterate sources in tariff order. Exclude missing or invalid observations, including signatures, mismatched identities and timestamps outside `[now − maxAge, now]`. Reject older observations for that source or contradictory values at the same timestamp.
4. Include all remaining sources. If fewer than `minFresh` qualify, abort without a charge or partial answer.
5. A source is billable on first use or if its price or availability changed since that buyer's last accepted reading. Two field changes in one reading cost one charge. A new timestamp alone costs zero. An observed A → B → A sequence costs two updates after the initial reading. Unobserved transitions have no price.
6. Multiply the number of billable sources by the quoted price. Reject an over-budget or unfunded order in full. Credit each billable source `price − fee`. In wCTX credit the pool `holderFee` and operations `fee − holderFee` per billable source. In uTEST credit operations the entire fee. Total credits must equal the debit.
7. Save each accepted observation including free updates. Preserve omitted sources for future comparison. Set `head` to this order ID only for a nonzero spend. Persist the signed receipt and order digest even when free. Commit all writes together or roll them back.

A refusal before commit leaves no success record. A signed but unexecuted order may still succeed if submitted again during its validity window. Early revocation is outside this draft.

## 5. Verification and recovery

A success body is `{"receipt":"<gateway JWS>"}`. The signed payload contains `orderHash`, settlement time `at` inside the quote window, `lines`, aggregate `fee`, `total` and the resulting `head`. Each line contains exactly `source`, the publisher token `proof` and its `credit`. In wCTX add aggregate `holderFee` and `platformFee`. Their sum must equal `fee`.

Verify every signature, the order binding and all amounts from the prior state at receipt time. Reject duplicate or reordered lines, impossible totals and inconsistent heads. A cached receipt can restore accounting after a timeout. Check freshness separately at delivery time. Only the returned lines belong to this response. The buyer's stored state may also contain older sources.

| Status | Example error codes in the JSON field `error` |
| --- | --- |
| 400 / 401 / 403 | `bad_order`, `bad_signature`, `unapproved_terms` |
| 404 / 405 / 413 / 415 | `not_found`, `method`, `too_large`, `media_type` |
| 409 | `expired_quote`, `wrong_quote`, `head_conflict`, `id_conflict`, `over_budget`, `insufficient_funds`, `epoch_closed` |
| 503 / 500 | `not_enough_fresh`, `internal` |

## 6. wCTX close

Use 1–128 distinct holder accounts disjoint from trading and system accounts. Weights are positive integers up to 9,007,199,254,740,991 in a common CTX denomination. Sort by ascending ASCII ID. The snapshot digest is SHA-256 in lowercase hex over the compact UTF-8 array of pairs, e.g. `[["east",300],["north",600],["west",100]]`.

The operator closes the snapshot locally. Allocate all pool units by largest remainder with exact integer products, descending fractional remainders and ascending ASCII account IDs for ties. Debit the pool, credit holders and store the signed `distribution` payload in one transaction. It contains exactly `service`, `sku`, `snapshot`, `unit`, `pool` and `payouts` mapping each account to an integer credit. Repeated close returns the same statement.

Verify using the pinned terms, gateway key, snapshot and expected pool total from the complete receipt set. See [the worked example](WCTX.md). The full demo distributes 250 micro-wCTX. The shorter fixture distributes 200.

## 7. Boundaries

Keep signed requests private. Replays can retrieve previous answers. Zero-budget probes may expose whether data changed. Production would require separate designs for rate limits, secure keys, replay retention, external reconciliation, independent snapshot validation, disputes and refunds. The local demo has no real settlement or on-chain integration.
