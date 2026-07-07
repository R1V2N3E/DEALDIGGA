import type { ExtractionMethod, Provenance, SourceId } from "@/lib/types";
import { clamp } from "@/lib/format";

/**
 * Per-factor confidence (evaluation framework §6):
 *   c = base(source class) × method_modifier × freshness (+ corroboration)
 * Freshness decays by fact volatility, not uniformly (§6.2).
 */

/** Base confidence per source class (§6.1). Registry APIs are issuing registries. */
const SOURCE_BASE: Record<SourceId, number> = {
  brreg: 0.95,
  "recherche-entreprises": 0.95,
  cvrapi: 0.95,
  "de-handelsregister": 0.95, // issuing registry (memo: DC base 0.95)
  openregister: 0.75, // curated aggregator (memo §5: only when the registry lacks the field)
  gleif: 0.9, // official public database
  websignal: 0.45, // single weak web signal (homepage probe)
  "epo-lod": 0.9, // official EPO public database (linked open data)
  "ademe-rge": 0.9, // official public directory (ADEME RGE, data.ademe.fr)
  derived: 0.5, // class-B inference from our own ingested sample (observed lower bound)
};

/** Official filings (annual accounts) rank slightly below the registry itself. */
const ACCOUNTS_BASE = 0.9;

const METHOD_MODIFIER: Record<ExtractionMethod, number> = {
  structured_parse: 1.0,
  deterministic: 0.95,
  llm_extraction: 0.85,
  llm_classification: 0.7,
  model_inference: 1.0, // inference carries its own low base (e.g. 0.30 rung 3)
};

export type FactType =
  | "registry" // existence, officers, capital — event-driven, 36-month half-life
  | "accounts" // annual accounts — cadence-aware (§6.2)
  | "web"; // web presence — 12-month half-life

const HALF_LIFE_MONTHS: Record<FactType, number> = {
  registry: 36,
  accounts: 12,
  web: 12,
};

const FRESHNESS_FLOOR = 0.2;

function monthsBetween(fromIso: string | undefined, asOf: Date): number {
  if (!fromIso) return 0;
  const from = new Date(fromIso).getTime();
  if (Number.isNaN(from)) return 0;
  return Math.max(0, (asOf.getTime() - from) / (30.44 * 24 * 3600 * 1000));
}

/**
 * Freshness for fetch-dated facts: excess age is time since we last
 * confirmed the fact at its source.
 */
export function freshnessFromFetch(fetchedAt: string | undefined, factType: FactType, asOf: Date): number {
  const excess = monthsBetween(fetchedAt, asOf);
  return Math.max(FRESHNESS_FLOOR, Math.pow(0.5, excess / HALF_LIFE_MONTHS[factType]));
}

/**
 * Accounts freshness keyed to the statutory filing cadence (§6.2): the
 * latest filing that can legally exist (FY end + ~12-month lag) is fully
 * fresh; only years beyond that expectation decay. Prevents punishing the
 * structural DACH filing lag twice.
 */
export function accountsFreshness(latestFiledYear: number | undefined, asOf: Date): number {
  if (latestFiledYear === undefined) return FRESHNESS_FLOOR;
  const expectedLatest = asOf.getUTCFullYear() - 2; // FY(n) expected on file ~12m after FY end
  const excessYears = Math.max(0, expectedLatest - latestFiledYear);
  return Math.max(FRESHNESS_FLOOR, Math.pow(0.5, (excessYears * 12) / HALF_LIFE_MONTHS.accounts));
}

export interface ConfidenceInput {
  prov: Provenance | undefined;
  factType: FactType;
  asOf: Date;
  /** Override the source-class base (e.g. accounts 0.90, estimator rung 0.30). */
  baseOverride?: number;
  method?: ExtractionMethod;
  /** Precomputed freshness (e.g. accountsFreshness) — skips fetch-age decay. */
  freshnessOverride?: number;
  /** +0.10 per additional independent agreeing source class, max +0.20 (§6.1). */
  corroboratingSources?: number;
}

export function factorConfidence(input: ConfidenceInput): number {
  const base =
    input.baseOverride ??
    (input.prov ? (SOURCE_BASE[input.prov.source] ?? 0.6) : 0.35);
  const method = METHOD_MODIFIER[input.method ?? input.prov?.method ?? "structured_parse"];
  const freshness =
    input.freshnessOverride ?? freshnessFromFetch(input.prov?.fetchedAt, input.factType, input.asOf);
  const corroboration = Math.min(0.2, (input.corroboratingSources ?? 0) * 0.1);
  return clamp(base * method * freshness + corroboration, 0, 1);
}

export { ACCOUNTS_BASE };
