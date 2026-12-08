# Architecture

```
          ┌── crawl (safe fetch, robots, limits) ──┐
sources ──┼── Search Console (CSV or API) ─────────┼──▶ evidence pack ──▶ scoring ──▶ findings ──▶ recommendations
          └── adapters (operator-listed) ──────────┘     (provenance,       (rules,      (deterministic     (proposed → approved →
                                                           digest)           pure)        + optional BYOK)   implemented → measured)
```

Everything is plain Node.js ESM with no dependencies.

| Module | Responsibility |
|---|---|
| `src/crawler.mjs` | Connect-time SSRF guard, redirect re-validation, `robots.txt`, size/time/page limits. |
| `src/inspect.mjs` | Parse a page into facts; convert facts to evidence rows. No judgement. |
| `src/gsc.mjs` | CSV parser; service-account JWT (RS256 via `node:crypto`); Search Analytics client with pagination. |
| `src/evidence.mjs` | Evidence contract: provenance required, scalar values, secrets dropped, timestamps validated, pack digest, citation catalog. |
| `src/score.mjs` | Pure, deterministic opportunity rules and score. Same evidence in, same ranking out. |
| `src/reason.mjs` | Deterministic diagnosis with competing hypotheses and stated limits. Works offline. |
| `src/ai.mjs` | Optional BYOK model call with cost reservation, hard caps, no retries, strict output validation. |
| `src/investigate.mjs` | One investigation: observe → pack → score → reason → record. Reports per-source health. |
| `src/workflow.mjs` | Recommendation lifecycle, hash-bound approval, append-only decision log, outcome comparison. |
| `src/edition.mjs` | Entitlement contract (limits and features) and adapter-name rules. |
| `src/server.mjs` | Loopback HTTP API and static dashboard with CSRF/Host/CSP protections. |
| `src/store.mjs` | Single-host JSON store: exclusive lock, atomic rename, one backup. |

## Scoring

`score = impact × (0.5 + 0.5 × confidence) × effort`, clamped to 0–100.

- **Impact** is derived from missed clicks (`(expected CTR for the position − actual CTR) × impressions`) for snippet gaps, an estimated gain for page-two pages, or the sum of observed issue weights for on-page hygiene.
- **Confidence** is `√(impressions / 1000)` capped at 1 for search-based findings and 0.9 for directly observed page facts.
- **Effort** discounts harder work: metadata 1.0, on-page 0.9, technical 0.7, content 0.6.
- Minimum volume: 100 impressions before a search-based verdict is given.

The expected-CTR curve is a model input, not a promise. Every opportunity exposes its components and evidence.

## Evidence rules

1. Every record names its source (`source_ref`), metric, value, observation time and expiry.
2. Absence is not zero: a missing value is stored as null and is not citable.
3. Page text and queries are untrusted data. Secret-looking or email-like strings are dropped.
4. Search Console query rows are marked **partial** (anonymised and capped rows are missing). Search Console `date` snapshots are not summed across overlapping windows: outcome comparison uses matched windows you provide.

## Model reasoning (optional)

Prompt input is the single opportunity plus a catalog of citable evidence with short keys (`c000`, …). The model returns a small JSON object that may cite only those keys. The server rejects unknown keys, causal or sensitive language, extra fields and over-confident claims. The deterministic finding always remains primary; the model view is stored separately with its model and cost.

Built-in price table (USD per million tokens, input/output; published pricing checked 2026-12-08): `claude-haiku-5-5` 0.10/0.50, `claude-sonnet-5-5` 2/10. Set `QAV_LLM_INPUT_USD_PER_MTOK` and `QAV_LLM_OUTPUT_USD_PER_MTOK` for any other model; with no known price the request is refused.

## Data

`data/data.json` holds projects, investigations (with their evidence), recommendations, an append-only decision log, outcomes, imported Search Console snapshots and the model ledger. Back it up by copying the directory while QAV is stopped.
