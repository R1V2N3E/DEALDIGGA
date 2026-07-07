import { DEFAULT_WEIGHTS } from "@/lib/types";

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
  weights?: { fit: number; sellability: number; confidence: number };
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
    weightsJson: JSON.stringify(body.weights ?? DEFAULT_WEIGHTS),
    active: body.active ?? true,
  };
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
