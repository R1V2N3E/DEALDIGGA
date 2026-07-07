import { describe, expect, it } from "vitest";
import { computeDealScore, validateRegistry, PILLARS, SIGNALS } from "@/scoring";
import { estimateFinancials } from "@/scoring/estimate";
import type { BuyBox, NormalizedCompany, Provenance } from "@/lib/types";
import { DEFAULT_DIMENSION_WEIGHTS } from "@/lib/types";

/** Synthetic fixtures — test-only, never reachable from product code. */
const prov: Provenance = { source: "brreg", ref: "test://fixture", fetchedAt: "2026-06-20T00:00:00Z" };
const AS_OF = new Date("2026-07-01");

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
        { name: "Ola Nordmann", role: "Daglig leder", roleCode: "DAGL", birthYear: 1961, active: true },
        { name: "Kari Nordmann", role: "Styrets leder", roleCode: "LEDE", birthYear: 1963, active: true },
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
  weights: DEFAULT_DIMENSION_WEIGHTS,
};

// ---------------------------------------------------------------- registry

describe("signal registry", () => {
  it("passes its own invariants (weights, fact ownership, pillar wiring)", () => {
    expect(validateRegistry()).toEqual([]);
  });

  it("pillar factor weights sum to 1 within every pillar", () => {
    for (const pillar of PILLARS) {
      const sum = SIGNALS.filter((s) => s.pillar === pillar.id).reduce((a, s) => a + s.weight, 0);
      expect(Math.abs(sum - 1), `pillar ${pillar.id} weights sum to ${sum}`).toBeLessThan(1e-9);
    }
  });
});

// ---------------------------------------------------------------- engine

describe("computeDealScore", () => {
  it("is deterministic for identical inputs", () => {
    const a = computeDealScore(fixtureCompany(), buyBox, AS_OF);
    const b = computeDealScore(fixtureCompany(), buyBox, AS_OF);
    expect(a).toEqual(b);
  });

  it("scores a strong succession target: high CP, provisional DealScore, honest enrich routing", () => {
    const r = computeDealScore(fixtureCompany(), buyBox, AS_OF);
    // Registry-only evidence cannot clear the DC floor (framework §7.2 D1):
    // the correct v1 status for a good lead is "enrich", with a provisional score.
    expect(r.status).toBe("enrich");
    expect(r.statusReason).toMatch(/DataConfidence|coverage/);
    expect(r.dataConfidence).toBeLessThan(0.35);
    expect(r.dealScoreRaw).toBeGreaterThan(55);
    expect(r.dealScore).toBeDefined();
    const cp = r.dimensions.find((d) => d.id === "cp")!;
    expect(cp.score).toBeGreaterThan(75); // age 64 + 28y tenure + no successor
    expect(r.flags.filter((f) => f.severity === "gate")).toEqual([]);
  });

  it("carries the §7.5 evidence contract on every factor", () => {
    const r = computeDealScore(fixtureCompany(), buyBox, AS_OF);
    expect(r.factors.length).toBeGreaterThan(8);
    for (const f of r.factors) {
      expect(f.reason.length, f.signalId).toBeGreaterThan(10);
      expect(f.provenance.length, f.signalId).toBeGreaterThan(0);
      expect(f.score).toBeGreaterThanOrEqual(0);
      expect(f.score).toBeLessThanOrEqual(100);
      expect(f.confidence).toBeGreaterThan(0);
      expect(f.confidence).toBeLessThanOrEqual(1);
      expect(f.effectiveWeight).toBeGreaterThan(0);
    }
  });

  it("renormalizes weights over available factors within each pillar", () => {
    const r = computeDealScore(fixtureCompany(), buyBox, AS_OF);
    const pillarIds = [...new Set(r.factors.map((f) => f.pillar))];
    for (const pid of pillarIds) {
      const fs = r.factors.filter((f) => f.pillar === pid);
      const sum = fs.reduce((a, f) => a + f.effectiveWeight, 0);
      expect(Math.abs(sum - 1), `pillar ${pid} effective weights sum to ${sum}`).toBeLessThan(0.01);
    }
  });

  it("applies the DealScore composite and DC multiplier formula (§7.1)", () => {
    const r = computeDealScore(fixtureCompany(), buyBox, AS_OF);
    const expected = Math.round((r.dealScoreRaw as number) * (0.5 + 0.5 * r.dataConfidence));
    expect(r.dealScore).toBe(expected);
  });

  it("screens out wrong geography before scoring (PreScore, §9.1)", () => {
    const r = computeDealScore(fixtureCompany({ country: "US" }), buyBox, AS_OF);
    expect(r.status).toBe("screened_out");
    expect(r.statusReason).toContain("US");
    expect(r.factors).toEqual([]);
    expect(r.dealScore).toBeUndefined();
  });

  it("disqualifies inactive companies via gate G1", () => {
    const r = computeDealScore(fixtureCompany({ status: { value: "inactive", prov } }), buyBox, AS_OF);
    expect(r.status).toBe("disqualified");
    expect(r.flags.map((f) => f.id)).toContain("G1");
    expect(r.dealScore).toBeUndefined(); // gated leads get no ranking output
  });

  it("disqualifies via G3 only when filed profit is entirely below 0.4× the band floor", () => {
    const tiny = computeDealScore(
      fixtureCompany({
        financials: { years: [{ year: 2024, currency: "NOK", revenue: 3_000_000, netIncome: 400_000 }], prov },
      }),
      buyBox,
      AS_OF,
    );
    expect(tiny.status).toBe("disqualified");
    expect(tiny.flags.map((f) => f.id)).toContain("G3");
  });

  it("does NOT gate on an estimate whose interval straddles the G3 floor (§2.3)", () => {
    // No accounts: profit is estimated as an interval [€122k, €756k];
    // floor is €120k — interval not entirely below, so no gate.
    const r = computeDealScore(fixtureCompany({ financials: undefined }), buyBox, AS_OF);
    expect(r.status).not.toBe("disqualified");
    const pl = r.factors.find((f) => f.signalId === "aq.fin.profit_level")!;
    expect(pl.estimated).toBe(true);
    expect(pl.interval).toBeDefined();
    expect(pl.estimationMethod).toContain("rung 3");
    // Estimation lowers per-factor confidence well below the filed-accounts case.
    const filed = computeDealScore(fixtureCompany(), buyBox, AS_OF).factors.find(
      (f) => f.signalId === "aq.fin.profit_level",
    )!;
    expect(pl.confidence).toBeLessThan(filed.confidence - 0.3);
  });

  it("disqualifies via G5 when the sector is on the thesis exclusion list", () => {
    const r = computeDealScore(fixtureCompany(), { ...buyBox, naceCodesExclude: ["43.2"] }, AS_OF);
    expect(r.status).toBe("disqualified");
    expect(r.flags.map((f) => f.id)).toContain("G5");
  });

  it("missing-data rule: excludes factors, reduces DC, never scores unknown as bad (§1.2)", () => {
    const full = computeDealScore(fixtureCompany(), buyBox, AS_OF);
    const bare = computeDealScore(
      fixtureCompany({ officers: undefined, incorporated: undefined, ownership: undefined }),
      buyBox,
      AS_OF,
    );
    // Succession factors are excluded, not scored low:
    expect(bare.factors.find((f) => f.signalId === "cp.owner_age")).toBeUndefined();
    expect(bare.factors.find((f) => f.signalId === "cp.no_successor_visible")).toBeUndefined();
    // The missing weight shows up as reduced confidence, not a reduced score:
    expect(bare.dataConfidence).toBeLessThan(full.dataConfidence);
    const bareCp = bare.dimensions.find((d) => d.id === "cp")!;
    expect(bareCp.lowCoverage).toBe(true);
    // Remaining CP factors still score on their own merits (never "unknown = bad").
    expect(bareCp.score).toBeGreaterThan(40);
  });

  it("group ownership lowers structure cleanliness (AQ.legal), evidence names the parent", () => {
    const independent = computeDealScore(fixtureCompany(), buyBox, AS_OF);
    const grouped = computeDealScore(
      fixtureCompany({ ownership: { value: { inGroup: true, parentName: "BigCorp Holding" }, prov } }),
      buyBox,
      AS_OF,
    );
    const indF = independent.factors.find((f) => f.signalId === "aq.legal.structure_cleanliness")!;
    const grpF = grouped.factors.find((f) => f.signalId === "aq.legal.structure_cleanliness")!;
    expect(grpF.score).toBeLessThan(indF.score);
    expect(grpF.reason).toContain("BigCorp");
    expect(grouped.dimensions.find((d) => d.id === "aq")!.score!).toBeLessThanOrEqual(
      independent.dimensions.find((d) => d.id === "aq")!.score!,
    );
  });

  it("low-coverage StandOut routes to enrichment (D1), not to the stand-out screen (S1)", () => {
    // SO evidence in v1 is resonance-only → low coverage. Even with SO < 35 the
    // lead must go to enrich (missing data is not a stand-out failure).
    const r = computeDealScore(fixtureCompany(), buyBox, AS_OF);
    const so = r.dimensions.find((d) => d.id === "so")!;
    expect(so.lowCoverage).toBe(true);
    expect(so.score).toBeLessThan(35);
    expect(r.status).toBe("enrich");
    expect(r.flags.map((f) => f.id)).not.toContain("S1");
  });

  it("thesis dimension weights change the composite (§7.4 overrides)", () => {
    const aqHeavy = computeDealScore(fixtureCompany(), { ...buyBox, weights: { aq: 0.8, cp: 0.1, so: 0.1 } }, AS_OF);
    const cpHeavy = computeDealScore(fixtureCompany(), { ...buyBox, weights: { aq: 0.1, cp: 0.8, so: 0.1 } }, AS_OF);
    // CP (86) far exceeds AQ (≈68) on this fixture, so CP-heavy raw must be higher.
    expect(cpHeavy.dealScoreRaw!).toBeGreaterThan(aqHeavy.dealScoreRaw!);
  });
});

// ------------------------------------------------------- rank regression

describe("rank regression (synthetic graded fixture)", () => {
  // Deliberate expected ordering of provisional DealScores; statuses gate the rest.
  it("orders graded companies sanely and gates the right ones", () => {
    const strong = computeDealScore(fixtureCompany(), buyBox, AS_OF); // succession-ripe, in-band profit
    const younger = computeDealScore(
      fixtureCompany({
        officers: {
          list: [{ name: "Ung Leder", role: "Daglig leder", roleCode: "DAGL", birthYear: 1988, active: true }],
          prov,
        },
        incorporated: { value: "2015-04-01", prov },
      }),
      buyBox,
      AS_OF,
    ); // young owner, short tenure → lower CP
    const inactive = computeDealScore(fixtureCompany({ status: { value: "inactive", prov } }), buyBox, AS_OF);
    const foreign = computeDealScore(fixtureCompany({ country: "US" }), buyBox, AS_OF);
    const tinyProfit = computeDealScore(
      fixtureCompany({
        financials: { years: [{ year: 2024, currency: "NOK", revenue: 3_000_000, netIncome: 400_000 }], prov },
      }),
      buyBox,
      AS_OF,
    );

    // Relative order of scored leads is deliberate: succession-ripe > young owner.
    expect(strong.dealScore!).toBeGreaterThan(younger.dealScore!);
    const strongCp = strong.dimensions.find((d) => d.id === "cp")!.score!;
    const youngerCp = younger.dimensions.find((d) => d.id === "cp")!.score!;
    expect(strongCp - youngerCp).toBeGreaterThan(15);

    // Gated/screened leads never outrank scored ones (they carry no DealScore).
    expect(inactive.dealScore).toBeUndefined();
    expect(foreign.dealScore).toBeUndefined();
    expect(tinyProfit.dealScore).toBeUndefined();
  });
});

// ---------------------------------------------------------------- estimator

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
