import { DEFAULT_DIMENSION_WEIGHTS } from "@/lib/types";

/** Wire payload for creating/updating a thesis via the API. */
export interface ThesisPayload {
  name?: string;
  description?: string;
  countries?: string[];
  naceCodes?: string[];
  keywords?: string[];
  employeesMin?: number | null;
  employeesMax?: number | null;
  profitMinEur?: number | null;
  profitMaxEur?: number | null;
  revenueMinEur?: number | null;
  revenueMaxEur?: number | null;
  minCompanyAgeYears?: number | null;
  ownerAgeMin?: number | null;
  maxMultiple?: number | null;
  /** DealScore dimension weights (framework §7.1). */
  weights?: { aq: number; cp: number; so: number };
  active?: boolean;
}

/** Full column values for INSERT (all fields defaulted). */
export function fullThesisValues(body: ThesisPayload) {
  return {
    description: body.description ?? null,
    countriesJson: JSON.stringify(body.countries ?? []),
    naceCodesJson: JSON.stringify(body.naceCodes ?? []),
    keywordsJson: JSON.stringify(body.keywords ?? []),
    employeesMin: body.employeesMin ?? null,
    employeesMax: body.employeesMax ?? null,
    profitMinEur: body.profitMinEur ?? null,
    profitMaxEur: body.profitMaxEur ?? null,
    revenueMinEur: body.revenueMinEur ?? null,
    revenueMaxEur: body.revenueMaxEur ?? null,
    minCompanyAgeYears: body.minCompanyAgeYears ?? null,
    ownerAgeMin: body.ownerAgeMin ?? null,
    maxMultiple: body.maxMultiple ?? null,
    weightsJson: JSON.stringify(body.weights ?? DEFAULT_DIMENSION_WEIGHTS),
    active: body.active ?? true,
  };
}

function sameSet(a: string[] | undefined, b: string[] | undefined): boolean {
  const sa = new Set(a ?? []);
  const sb = new Set(b ?? []);
  return sa.size === sb.size && [...sa].every((v) => sb.has(v));
}

function sameNum(a: number | null | undefined, b: number | null | undefined): boolean {
  const na = a ?? null;
  const nb = b ?? null;
  if (na === null || nb === null) return na === nb;
  return Math.abs(na - nb) < 1e-9;
}

/**
 * True when an edit touches scoring inputs — gates, thresholds, matching
 * scope, or dimension weights. Drives the ux charter §1.2 re-score-impact
 * confirmation ("re-scores N companies"); name/description/active edits
 * do not trigger it.
 */
export function affectsScoring(before: ThesisPayload, after: ThesisPayload): boolean {
  if (!sameSet(before.countries, after.countries)) return true;
  if (!sameSet(before.naceCodes, after.naceCodes)) return true;
  if (!sameSet(before.keywords, after.keywords)) return true;
  const nums: (keyof ThesisPayload)[] = [
    "employeesMin",
    "employeesMax",
    "profitMinEur",
    "profitMaxEur",
    "revenueMinEur",
    "revenueMaxEur",
    "minCompanyAgeYears",
    "ownerAgeMin",
    "maxMultiple",
  ];
  for (const key of nums) {
    if (!sameNum(before[key] as number | null | undefined, after[key] as number | null | undefined)) {
      return true;
    }
  }
  const wa = before.weights;
  const wb = after.weights;
  if (Boolean(wa) !== Boolean(wb)) return true;
  if (wa && wb) {
    if (!sameNum(wa.aq, wb.aq) || !sameNum(wa.cp, wb.cp) || !sameNum(wa.so, wb.so)) return true;
  }
  return false;
}

/** Only the columns present in the payload, for PATCH semantics. */
export function partialThesisValues(body: ThesisPayload) {
  const set: Record<string, unknown> = {};
  if ("description" in body) set.description = body.description ?? null;
  if (body.countries !== undefined) set.countriesJson = JSON.stringify(body.countries);
  if (body.naceCodes !== undefined) set.naceCodesJson = JSON.stringify(body.naceCodes);
  if (body.keywords !== undefined) set.keywordsJson = JSON.stringify(body.keywords);
  if ("employeesMin" in body) set.employeesMin = body.employeesMin ?? null;
  if ("employeesMax" in body) set.employeesMax = body.employeesMax ?? null;
  if ("profitMinEur" in body) set.profitMinEur = body.profitMinEur ?? null;
  if ("profitMaxEur" in body) set.profitMaxEur = body.profitMaxEur ?? null;
  if ("revenueMinEur" in body) set.revenueMinEur = body.revenueMinEur ?? null;
  if ("revenueMaxEur" in body) set.revenueMaxEur = body.revenueMaxEur ?? null;
  if ("minCompanyAgeYears" in body) set.minCompanyAgeYears = body.minCompanyAgeYears ?? null;
  if ("ownerAgeMin" in body) set.ownerAgeMin = body.ownerAgeMin ?? null;
  if ("maxMultiple" in body) set.maxMultiple = body.maxMultiple ?? null;
  if (body.weights !== undefined) set.weightsJson = JSON.stringify(body.weights);
  if (body.active !== undefined) set.active = body.active;
  return set;
}
