/**
 * DealScout scoring engine — canonical model per docs/evaluation-framework.md.
 *
 * Pure and deterministic: `computeDealScore(company, buyBox, asOf)` is a
 * function of its inputs only — no network, no DB, no AI, no clock reads
 * beyond the injected `asOf`. Output is a DealScoreResult:
 * AcquisitionQuality / CloseProbability / StandOutQuality (0–100), a
 * DataConfidence multiplier (0–1), gates/caps/warnings, and a full §7.5
 * evidence trail on every factor.
 *
 * Structure:
 * - registry.ts — one declaration per factor (§2.5) + fact ownership (§2.6)
 * - rollup.ts — screens, gates, renormalizing roll-up, DC, composite, tiers
 * - anchors.ts / confidence.ts — §2.2 normalization and §6 confidence math
 * - resonance.ts / sector-classes.ts — curated config tables
 * - estimate.ts — financial estimation ladder rung 3 (§3.1.1)
 */

export {
  computeDealScore,
  FRAMEWORK_VERSION,
  DEFAULT_DC_MIN,
  DEFAULT_STAND_OUT_MIN,
} from "./rollup";
export {
  latestFinancial,
  profitEur,
  revenueEur,
  validateRegistry,
  SIGNALS,
  PILLARS,
  DIMENSION_LABELS,
} from "./registry";
export { estimateFinancials } from "./estimate";
