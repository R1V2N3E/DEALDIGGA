/**
 * Data-freshness display logic (R-04, ux charter §4.5 "system freshness").
 *
 * Mirrors the volatility cadences of evaluation-framework §6.2 for *display*
 * purposes only — the engine's DataConfidence math stays in src/scoring.
 * UI freshness is deliberately coarse: fresh / aging / stale, keyed by how
 * volatile the underlying fact class is. All functions take `now` so tests
 * stay deterministic.
 */

export type FreshnessState = "fresh" | "aging" | "stale";

/** Volatility class of a datum for freshness display (framework §6.2). */
export type FreshnessKind = "registry" | "accounts" | "web" | "hiring" | "listing" | "derived";

const DAY_MS = 24 * 3600 * 1000;

/** fresh ≤ [0], aging ≤ [1], stale beyond — in days. */
const THRESHOLDS: Record<FreshnessKind, [number, number]> = {
  registry: [90, 36 * 30],
  accounts: [90, 365], // fetch-date fallback; prefer accountsFreshness (year-based)
  web: [90, 365],
  hiring: [30, 120],
  listing: [14, 60],
  derived: [90, 365],
};

/** Unknown kinds (future sources) fall back to the middle "web" cadence. */
export function freshnessState(fetchedAt: string, kind: string, now = new Date()): FreshnessState {
  const t = new Date(fetchedAt).getTime();
  if (Number.isNaN(t)) return "stale";
  const ageDays = Math.max(0, (now.getTime() - t) / DAY_MS);
  const [freshMax, agingMax] = THRESHOLDS[kind as FreshnessKind] ?? THRESHOLDS.web;
  if (ageDays <= freshMax) return "fresh";
  if (ageDays <= agingMax) return "aging";
  return "stale";
}

/**
 * Latest fiscal year whose accounts must exist by `now`: FY end + statutory
 * ~12-month filing lag (framework §6.2 — the structural DACH/EU lag is never
 * punished as staleness). At any point of year Y, accounts for FY Y−2 are
 * required; FY Y−1 may legally still be in preparation.
 */
export function expectedAccountsYear(now = new Date()): number {
  return now.getUTCFullYear() - 2;
}

/** Accounts freshness is year-based, not fetch-date-based (§6.2). */
export function accountsFreshness(latestYear: number | null | undefined, now = new Date()): FreshnessState {
  if (latestYear === null || latestYear === undefined) return "stale";
  const expected = expectedAccountsYear(now);
  if (latestYear >= expected) return "fresh";
  if (latestYear === expected - 1) return "aging";
  return "stale";
}

/**
 * Map a provenance source id to its volatility class. Unknown ids (future
 * connectors) get the middle "web" cadence rather than crashing or hiding.
 */
export function sourceKind(source: string): FreshnessKind {
  switch (source) {
    case "brreg":
    case "recherche-entreprises":
    case "gleif":
    case "cvrapi":
    case "de-handelsregister":
      return "registry";
    case "openregister":
      return "accounts";
    case "websignal":
      return "web";
    case "derived":
      return "derived";
    default:
      return "web";
  }
}

/** Short display label + long hover name per source id; unknown ids render as-is. */
export function sourceLabel(source: string): { short: string; long: string } {
  switch (source) {
    case "brreg":
      return { short: "brreg", long: "Brønnøysundregistrene — Norwegian business registry" };
    case "recherche-entreprises":
      return { short: "recherche-entreprises", long: "recherche-entreprises.api.gouv.fr — French company registry API" };
    case "gleif":
      return { short: "gleif", long: "GLEIF — Global LEI Foundation database" };
    case "cvrapi":
      return { short: "cvrapi", long: "CVR — Danish business registry (via cvrapi.dk)" };
    case "de-handelsregister":
      return { short: "handelsregister", long: "Handelsregister — German commercial register (common register portal)" };
    case "openregister":
      return { short: "openregister", long: "OpenRegister — German financials from official Bundesanzeiger filings (commercial API)" };
    case "websignal":
      return { short: "webscan", long: "Company website scan — deterministic extraction" };
    case "derived":
      return { short: "derived", long: "Derived by DealDigga from stored inputs" };
    default:
      return { short: source, long: `Source: ${source}` };
  }
}
