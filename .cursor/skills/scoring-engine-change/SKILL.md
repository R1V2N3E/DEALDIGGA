---
name: scoring-engine-change
description: >-
  How DealDigga scoring is structured — fit score, likelihood-to-sell,
  confidence — and how to change it safely, including the mandatory
  evidence/explainability requirement, missing-data handling, and adding a new
  signal without breaking existing weights. Use when working in src/scoring,
  adding or tuning signals or weights, or whenever scores, ranking, confidence,
  or succession signals are involved.
---

# Scoring Engine Changes

Scoring lives in `src/scoring/`. It is pure and deterministic: functions over `NormalizedCompany` + `BuyBox` inputs. No network, no DB access, no AI calls, no reading the clock — take an `asOf` date parameter for anything age- or tenure-based so results are reproducible.

## Score structure

Three outputs per company:

- Fit score (0–100): match against the buy-box — industry, geography, size, financial thresholds.
- Likelihood-to-sell (0–100): succession and exit signals — owner age, owner tenure, owner-managed with no visible successor, company age, stagnation.
- Confidence (0–1): completeness and freshness of the underlying data. It qualifies the score; it is not the score.

## Explainability is mandatory

Every score result carries evidence. Each contributing signal records: signal id, the raw input value(s) used, the provenance of those inputs, its weight, its contribution to the final score, and a human-readable reason ("Owner is 63 and sole managing director since 1998"). The UI renders this breakdown; a score without evidence is a bug, not an optimization.

## Missing data

A missing input never counts as zero and never silently drags a score down:

1. Exclude the signal from the calculation.
2. Renormalize weights across the signals that have data.
3. Reduce confidence in proportion to the weight of the missing signals.

## Adding a new signal

1. Declare it in the signal registry — one declaration with id, inputs, direction, and weight. Do not scatter signal logic across functions.
2. Give it an explicit weight and let central normalization rebalance; never hand-tune other signals' weights to "make room".
3. Feed its data availability into confidence.
4. Tests required before done:
   - Fixture with the signal present: expected score plus an evidence entry for it.
   - Fixture with the input missing: signal excluded, confidence reduced, no evidence entry.
   - Rank regression: existing fixture companies keep their relative order, or the reordering is deliberate and stated in your summary.

## Never

- Fetch, query a DB, or call AI from scoring. AI-derived signals arrive as pre-populated fields on `NormalizedCompany`.
- Return a score without evidence.
- Double-count one underlying fact via two signals (e.g. owner age and owner birth year).

## Repo reality (verified 2026-07, post P1-02 migration)

- The canonical AQ/CP/SO/DC model from `docs/evaluation-framework.md` IS the shipped engine. Entry point: `computeDealScore(nc, buyBox, asOf, thesisVersion?)` in `src/scoring/rollup.ts`, re-exported from `src/scoring/index.ts`. The old fit/sellability/confidence engine is gone.
- Types in `src/lib/types.ts`: `DealScoreResult { status, statusReason?, dealScore?, dealScoreRaw?, tier?, dataConfidence (0–1, 2dp), dimensions: DimensionScore[], factors: FactorEvidence[], flags: ScoreFlag[], frameworkVersion, thesisVersion?, asOf }`. `FactorEvidence` carries the §7.5 contract: inputs, value, score, weight, effectiveWeight, contribution, confidence, reason, provenance, flags, estimated/interval/estimationMethod.
- Signal registry: `src/scoring/registry.ts` — one `SignalDecl` per factor (id like `aq.fin.profit_level`, dimension, pillar, weight, availability class, `compute(ctx)`). `validateRegistry()` enforces pillar-weight sums and fact ownership (§2.6); a factor whose inputs are missing returns `undefined` → excluded + renormalized, never scored as bad. Supporting modules: `anchors.ts` (piecewise anchor curves), `confidence.ts` (source-class/freshness/extraction DC math), `resonance.ts`, `sector-classes.ts`, `estimate.ts` (benchmark estimator).
- Roll-up in `rollup.ts`: PreScore screens → gates G1/G3/G5 → pillar/dimension renormalization + caps → `DealScore = raw × (0.5 + 0.5·DC)` → S1 (SO < 35, only when SO coverage is adequate) and D1 (DC < 0.35 or LOW_COVERAGE → status `enrich`). Statuses: `ranked | enrich | stand_out_fail | disqualified | screened_out`.
- Persistence: `scores` table has aq/cp/so/dc/deal_score/deal_score_raw/tier/status/status_reason/flags_json/result_json (full `DealScoreResult`) + framework/thesis versions; legacy fit/sellability/confidence/composite/signals_json columns are nullable and nulled on rewrite — do not write them.
- With registry-only data (v1 connectors) DC tops out ≈0.25–0.30, so nearly all real companies route to `enrich`, not `ranked`. That is by design (D1); the screener sorts by provisional DealScore within status.
- Tests: vitest — `tests/scoring.test.ts` (registry invariants, gates/screens, missing-data, DC formula, synthetic rank regression), `tests/ai-golden.test.ts` + `tests/ai/golden/fixtures.ts` (AI golden set reading the new shape); `npm run test`.
