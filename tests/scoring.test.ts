import { describe, expect, it } from "vitest";
import { computeScore } from "@/scoring";
import { estimateFinancials } from "@/scoring/estimate";
import type { BuyBox, NormalizedCompany, Provenance } from "@/lib/types";
import { DEFAULT_WEIGHTS } from "@/lib/types";

/** Synthetic fixture — test-only, never reachable from product code. */
const prov: Provenance = { source: "brreg", ref: "test://fixture", fetchedAt: new Date().toISOString() };

function fixtureCompany(overrides: Partial<NormalizedCompany> = {}): NormalizedCompany {
  return {
    registryKey: "NO:000000000",
    country: "NO",
    name: { value: "Fixture Rør AS", prov },
    status: { value: "active", prov },
    industry: { value: { code: "43.221", system: "NACE", label: "Rørleggerarbeid" }, prov },
    incorporated: { value: "1998-04-01", prov },
    employees: { value: { count: 45 }, prov },
    officers: {
      list: [
        { name: "Ola Nordmann", role: "Daglig leder", roleCode: "DAGL", birthDate: "1961-02-10", active: true },
        { name: "Kari Nordmann", role: "Styrets leder", roleCode: "LEDE", birthDate: "1963-07-22", active: true },
      ],
      prov,
    },
    financials: {
      years: [{ year: 2024, currency: "NOK", revenue: 95_000_000, netIncome: 9_000_000 }],
      prov,
    },
    ownership: { value: { inGroup: false }, prov },
    ...overrides,
  };
}

const buyBox: BuyBox = {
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
  weights: DEFAULT_WEIGHTS,
};

describe("computeScore", () => {
  it("scores a strong succession target highly on all groups", () => {
    const result = computeScore(fixtureCompany(), buyBox, new Date("2026-07-01"));
    expect(result.fit).toBeGreaterThan(80);
    expect(result.sellability).toBeGreaterThan(65);
    expect(result.confidence).toBeGreaterThan(70);
    expect(result.composite).toBeGreaterThan(70);
  });

  it("every signal carries evidence text", () => {
    const result = computeScore(fixtureCompany(), buyBox, new Date("2026-07-01"));
    for (const s of result.signals) {
      expect(s.evidence.length).toBeGreaterThan(4);
      expect(s.score).toBeGreaterThanOrEqual(0);
      expect(s.score).toBeLessThanOrEqual(100);
    }
  });

  it("penalizes wrong geography and inactive status", () => {
    const off = computeScore(
      fixtureCompany({
        country: "US",
        status: { value: "inactive", prov },
      }),
      buyBox,
      new Date("2026-07-01"),
    );
    const on = computeScore(fixtureCompany(), buyBox, new Date("2026-07-01"));
    expect(off.fit).toBeLessThan(on.fit - 25);
  });

  it("marks profit as estimated when no accounts exist", () => {
    const result = computeScore(fixtureCompany({ financials: undefined }), buyBox, new Date("2026-07-01"));
    const profitSignal = result.signals.find((s) => s.key === "profit");
    expect(profitSignal?.estimated).toBe(true);
  });

  it("neutralizes sellability when no succession data exists", () => {
    const result = computeScore(
      fixtureCompany({ officers: undefined, ownership: undefined, incorporated: undefined }),
      buyBox,
      new Date("2026-07-01"),
    );
    expect(result.sellability).toBeGreaterThanOrEqual(40);
    expect(result.sellability).toBeLessThanOrEqual(60);
  });

  it("group-ownership drops sellability", () => {
    const independent = computeScore(fixtureCompany(), buyBox, new Date("2026-07-01"));
    const grouped = computeScore(
      fixtureCompany({ ownership: { value: { inGroup: true, parentName: "BigCorp Holding" }, prov } }),
      buyBox,
      new Date("2026-07-01"),
    );
    expect(grouped.sellability).toBeLessThan(independent.sellability);
  });
});

describe("estimateFinancials", () => {
  it("estimates from headcount and industry", () => {
    const est = estimateFinancials(fixtureCompany({ financials: undefined }));
    expect(est).toBeDefined();
    expect(est!.revenueLowEur).toBeGreaterThan(0);
    expect(est!.netIncomeHighEur).toBeGreaterThan(est!.netIncomeLowEur);
    expect(est!.basis).toContain("employees");
  });

  it("returns undefined without headcount", () => {
    expect(estimateFinancials(fixtureCompany({ employees: undefined, financials: undefined }))).toBeUndefined();
  });
});
