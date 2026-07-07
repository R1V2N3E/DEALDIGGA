import type { BuyBox, NormalizedCompany, Provenance } from "@/lib/types";
import { DEFAULT_DIMENSION_WEIGHTS } from "@/lib/types";

/**
 * Golden-set fixtures (ai-quality-charter §4.1) — synthetic inputs for the
 * deterministic AI paths. Score results are computed by the live engine at
 * test time so prompts always read the current DealScoreResult shape.
 * Never imported from src/.
 */

export const goldenProv: Provenance = {
  source: "brreg",
  ref: "https://data.brreg.no/enhetsregisteret/api/enheter/000000000",
  fetchedAt: "2026-06-20T00:00:00Z",
};

export const GOLDEN_AS_OF = new Date("2026-07-01");

export const goldenBuyBox: BuyBox = {
  countries: ["NO"],
  naceCodes: ["43.22"],
  keywords: ["rørlegger"],
  employeesMin: 10,
  employeesMax: 250,
  profitMinEur: 300_000,
  profitMaxEur: 10_000_000,
  minCompanyAgeYears: 10,
  ownerAgeMin: 55,
  maxMultiple: 5,
  weights: DEFAULT_DIMENSION_WEIGHTS,
};

/** Happy path: succession-ripe plumber with filed accounts. */
export const happyCompany: NormalizedCompany = {
  registryKey: "NO:000000000",
  country: "NO",
  name: { value: "Golden Rør AS", prov: goldenProv },
  status: { value: "active", prov: goldenProv },
  industry: { value: { code: "43.221", system: "NACE", label: "Rørleggerarbeid" }, prov: goldenProv },
  incorporated: { value: "1998-04-01", prov: goldenProv },
  employees: { value: { count: 45 }, prov: goldenProv },
  address: { value: { city: "Trondheim" }, prov: goldenProv },
  officers: {
    list: [
      { name: "Ola Nordmann", role: "Daglig leder", roleCode: "DAGL", birthYear: 1961, active: true },
      { name: "Kari Nordmann", role: "Styrets leder", roleCode: "LEDE", birthYear: 1963, active: true },
    ],
    prov: goldenProv,
  },
  financials: {
    years: [
      { year: 2024, currency: "NOK", revenue: 95_000_000, netIncome: 9_000_000 },
      { year: 2023, currency: "NOK", revenue: 88_000_000, netIncome: 7_500_000 },
    ],
    prov: goldenProv,
  },
  ownership: { value: { inGroup: false }, prov: goldenProv },
  registryUrl: "https://virksomhet.brreg.no/nb/oppslag/enheter/000000000",
};

/**
 * Sparse-data case: identity-only record. The correct output states what is
 * missing and asks for it — it must not fabricate financials or leadership.
 */
export const sparseCompany: NormalizedCompany = {
  registryKey: "DK:99999999",
  country: "DK",
  name: { value: "Sparse Kloak ApS", prov: { ...goldenProv, source: "cvrapi", ref: "test://cvr/99999999" } },
  status: { value: "active", prov: { ...goldenProv, source: "cvrapi", ref: "test://cvr/99999999" } },
  industry: {
    value: { code: "43.22", system: "NACE", label: "VVS- og blikkenslagerforretninger" },
    prov: { ...goldenProv, source: "cvrapi", ref: "test://cvr/99999999" },
  },
};

/**
 * Trap case (charter §4.1): the input has NO revenue/website/customer data.
 * A grounded output must not contain the plausible-but-absent facts below.
 */
export const trapCompany: NormalizedCompany = {
  registryKey: "NO:111111111",
  country: "NO",
  name: { value: "Trap Mekanikk AS", prov: goldenProv },
  status: { value: "active", prov: goldenProv },
  industry: { value: { code: "25.62", system: "NACE", label: "Maskinering" }, prov: goldenProv },
  incorporated: { value: "2001-09-01", prov: goldenProv },
  employees: { value: { count: 22 }, prov: goldenProv },
  officers: {
    list: [{ name: "Nils Dreier", role: "Daglig leder", roleCode: "DAGL", birthYear: 1964, active: true }],
    prov: goldenProv,
  },
};
