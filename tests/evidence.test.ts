import { describe, expect, it } from "vitest";
import {
  buildEvidenceTree,
  dcMultiplier,
  registryMetaFromSignals,
  type RegistryMeta,
} from "@/lib/evidence";
import type { DealScoreResult } from "@/lib/types";

/**
 * Evidence-tree view model (R-04, framework §7.5, ux charter U2/U3).
 *
 * The fixture below is a SYNTHETIC stored result_json string — modeled on
 * the framework §8 worked example (fictional company), parsed exactly like
 * the read path parses scores.result_json. No live data, no recomputation.
 */

const STORED_RESULT_JSON = JSON.stringify({
  status: "ranked",
  dealScore: 61,
  dealScoreRaw: 75.3,
  tier: "B",
  dataConfidence: 0.63,
  dimensions: [
    {
      id: "aq",
      label: "AcquisitionQuality",
      weight: 0.4,
      score: 72,
      confidence: 0.63,
      coverage: 0.8,
      lowCoverage: false,
      pillars: [
        {
          id: "aq.fin",
          label: "Financial quality",
          weight: 0.45,
          effectiveWeight: 0.45,
          score: 74,
          confidence: 0.55,
          coverage: 0.6,
          factorIds: ["aq.fin.profit_level", "aq.fin.margin_vs_peers"],
        },
        {
          id: "aq.ops",
          label: "Operations & transferability",
          weight: 0.15,
          effectiveWeight: 0.15,
          score: 60,
          confidence: 0.65,
          coverage: 1,
          factorIds: ["aq.ops.owner_dependency"],
        },
      ],
    },
    {
      id: "cp",
      label: "CloseProbability",
      weight: 0.3,
      score: 79,
      confidence: 0.6,
      coverage: 0.88,
      lowCoverage: false,
      pillars: [
        {
          id: "cp",
          label: "Close probability",
          weight: 1,
          effectiveWeight: 1,
          score: 79,
          confidence: 0.6,
          coverage: 0.88,
          factorIds: ["cp.owner_age"],
        },
      ],
    },
    {
      id: "so",
      label: "StandOutQuality",
      weight: 0.3,
      score: 76,
      confidence: 0.67,
      coverage: 0.4,
      lowCoverage: true,
      pillars: [
        {
          id: "so.diff",
          label: "Differentiation & niche leadership",
          weight: 0.3,
          effectiveWeight: 1,
          score: 77,
          confidence: 0.4,
          coverage: 1,
          factorIds: ["so.diff.niche_leadership"],
        },
      ],
    },
  ],
  factors: [
    {
      signalId: "aq.fin.margin_vs_peers",
      dimension: "aq",
      pillar: "aq.fin",
      label: "Margin vs sector",
      inputs: { marginPct: 19.6, sectorMedianPct: 11 },
      value: 19.6,
      score: 92,
      weight: 0.12,
      effectiveWeight: 0.2,
      contribution: 18.4,
      confidence: 0.8,
      reason: "19.6% EBITDA margin vs sector median ~11%",
      provenance: [
        { source: "brreg", ref: "https://data.brreg.no/x", fetchedAt: "2026-07-02T09:14:00Z" },
      ],
      flags: [],
    },
    {
      signalId: "aq.fin.profit_level",
      dimension: "aq",
      pillar: "aq.fin",
      label: "Profit vs thesis band",
      inputs: { profitEur: 4700000, bandEur: [3000000, 6000000] },
      value: 4700000,
      score: 92,
      weight: 0.18,
      effectiveWeight: 0.3,
      contribution: 27.6,
      confidence: 0.86,
      reason: "Adj. EBITDA est. €4.7M inside band near center",
      provenance: [
        { source: "derived", ref: "estimation ladder rung 2", fetchedAt: "2026-07-02T09:14:00Z", method: "model_inference" },
      ],
      flags: [],
      estimated: true,
      interval: [3900000, 5500000],
      estimationMethod: "headcount × sector revenue per employee",
    },
    {
      signalId: "aq.ops.owner_dependency",
      dimension: "aq",
      pillar: "aq.ops",
      label: "Owner dependency",
      inputs: { officers: 3 },
      value: "sole GF, two Prokuristen",
      score: 45,
      weight: 0.3,
      effectiveWeight: 0.3,
      contribution: 13.5,
      confidence: 0.7,
      reason: "Owner is sole managing director but bench exists",
      provenance: [
        { source: "brreg", ref: "https://data.brreg.no/roller", fetchedAt: "2026-07-02T09:14:00Z" },
      ],
      flags: [],
    },
    {
      signalId: "cp.owner_age",
      dimension: "cp",
      pillar: "cp",
      label: "Owner age",
      inputs: { birthYear: 1962, asOf: "2026-07-07" },
      value: 63,
      score: 95,
      weight: 0.2,
      effectiveWeight: 0.227,
      contribution: 21.6,
      confidence: 0.9,
      reason: "Sole managing director born 1962; prime succession window.",
      provenance: [
        { source: "brreg", ref: "https://data.brreg.no/roller", fetchedAt: "2026-07-02T09:14:00Z", method: "structured_parse" },
      ],
      flags: ["warn.cp.age_single_source"],
    },
    {
      signalId: "so.diff.niche_leadership",
      dimension: "so",
      pillar: "so.diff",
      label: "Niche leadership",
      inputs: { claim: "leading supplier" },
      value: "self-claimed",
      score: 77,
      weight: 0.3,
      effectiveWeight: 1,
      contribution: 77,
      confidence: 0.4,
      reason: "Self-published leadership claim, uncorroborated",
      provenance: [
        { source: "websignal", ref: "https://example.invalid/about", fetchedAt: "2026-07-05T10:00:00Z", method: "deterministic" },
      ],
      flags: [],
    },
    {
      // A factor from a FUTURE framework wave whose pillar id is not in the
      // stored pillar list — must render generically, never be dropped.
      signalId: "so.patents.families",
      dimension: "so",
      pillar: "so.patents",
      label: "Patent families",
      inputs: { families: 2 },
      value: 2,
      score: 62,
      weight: 0.3,
      effectiveWeight: 0.3,
      contribution: 18.6,
      confidence: 0.9,
      reason: "2 EP families via applicant-name match",
      provenance: [
        { source: "epo-ops", ref: "https://ops.epo.org/x", fetchedAt: "2026-07-06T00:00:00Z" },
      ],
      flags: [],
    },
  ],
  flags: [
    {
      id: "warn.cp.age_single_source",
      severity: "warn",
      label: "Age from a single source",
      detail: "Birth year seen in one registry record only",
      signalId: "cp.owner_age",
    },
  ],
  frameworkVersion: "1.0",
  thesisVersion: "2026-07-06T23:59:05.930Z",
  asOf: "2026-07-07T00:00:00Z",
});

function storedResult(): DealScoreResult {
  return JSON.parse(STORED_RESULT_JSON) as DealScoreResult;
}

const META: RegistryMeta = registryMetaFromSignals(
  [
    { id: "aq.fin.profit_level", pillar: "aq.fin", label: "Profit vs thesis band", weight: 0.18, inputs: ["financials.netIncome"] },
    { id: "aq.fin.margin_vs_peers", pillar: "aq.fin", label: "Margin vs sector", weight: 0.12, inputs: ["financials"] },
    { id: "aq.fin.customer_concentration", pillar: "aq.fin", label: "Customer concentration", weight: 0.1, inputs: ["reference-customer inference (not yet collected)"] },
    { id: "aq.ops.owner_dependency", pillar: "aq.ops", label: "Owner dependency", weight: 0.3, inputs: ["officers role structure"] },
    { id: "cp.owner_age", pillar: "cp", label: "Owner age", weight: 0.2, inputs: ["officers.birthYear"] },
    { id: "cp.for_sale_signals", pillar: "cp", label: "For-sale signals", weight: 0.17, inputs: ["succession-marketplace listings (not yet collected)"] },
    { id: "so.diff.niche_leadership", pillar: "so.diff", label: "Niche leadership", weight: 0.3, inputs: ["webFacts.leadership_claims"] },
  ],
  "1.0",
);

describe("buildEvidenceTree — stored result_json only, no recomputation", () => {
  it("nests dimension → pillar → factor exactly as stored", () => {
    const tree = buildEvidenceTree(storedResult(), META);
    expect(tree.dimensions.map((d) => d.dimension.id)).toEqual(["aq", "cp", "so"]);

    const aq = tree.dimensions[0];
    expect(aq.pillars.map((p) => p.pillar.id)).toEqual(["aq.fin", "aq.ops"]);
    const fin = aq.pillars[0];
    expect(fin.factors.map((f) => f.factor.signalId)).toEqual([
      "aq.fin.profit_level", // contribution 27.6 first
      "aq.fin.margin_vs_peers", // 18.4 second
    ]);
    // Stored numbers pass through verbatim — never recomputed.
    const profit = fin.factors[0].factor;
    expect(profit.effectiveWeight).toBe(0.3);
    expect(profit.contribution).toBe(27.6);
    expect(profit.interval).toEqual([3900000, 5500000]);
    expect(profit.estimationMethod).toBe("headcount × sector revenue per employee");
  });

  it("attaches result-level flags to the factor that raised them", () => {
    const tree = buildEvidenceTree(storedResult(), META);
    const cp = tree.dimensions[1].pillars[0];
    const ownerAge = cp.factors.find((f) => f.factor.signalId === "cp.owner_age");
    expect(ownerAge?.flags.map((f) => f.id)).toEqual(["warn.cp.age_single_source"]);
    const margin = tree.dimensions[0].pillars[0].factors[1];
    expect(margin.flags).toEqual([]);
  });

  it("names missing factors from registry meta when the framework version matches", () => {
    const tree = buildEvidenceTree(storedResult(), META);
    const fin = tree.dimensions[0].pillars[0];
    expect(fin.missing.map((m) => m.signalId)).toEqual(["aq.fin.customer_concentration"]);
    expect(fin.missing[0].missingInputs.join(" ")).toContain("not yet collected");
    expect(fin.missing[0].weight).toBe(0.1);

    const cp = tree.dimensions[1].pillars[0];
    expect(cp.missing.map((m) => m.signalId)).toEqual(["cp.for_sale_signals"]);
  });

  it("reports missing weight and renormalization honestly from stored coverage", () => {
    const tree = buildEvidenceTree(storedResult(), META);
    const fin = tree.dimensions[0].pillars[0];
    expect(fin.missingWeightPct).toBe(40); // coverage 0.6
    expect(fin.renormalized).toBe(true);
    const ops = tree.dimensions[0].pillars[1];
    expect(ops.missingWeightPct).toBe(0); // coverage 1
    expect(ops.renormalized).toBe(false);
  });

  it("never names missing factors from a drifted registry version", () => {
    const drifted: RegistryMeta = { ...META, frameworkVersion: "2.0" };
    const tree = buildEvidenceTree(storedResult(), drifted);
    for (const dim of tree.dimensions) {
      for (const pillar of dim.pillars) expect(pillar.missing).toEqual([]);
    }
    // The stored-coverage arithmetic still reports the gap.
    expect(tree.dimensions[0].pillars[0].missingWeightPct).toBe(40);
  });

  it("works without registry meta at all (missing list empty, % honest)", () => {
    const tree = buildEvidenceTree(storedResult());
    expect(tree.dimensions[0].pillars[0].missing).toEqual([]);
    expect(tree.dimensions[0].pillars[0].missingWeightPct).toBe(40);
  });

  it("renders factors of unknown future pillar kinds generically instead of dropping them", () => {
    const tree = buildEvidenceTree(storedResult(), META);
    const so = tree.dimensions[2];
    // Stored JSON can carry pillar ids newer than the compiled PillarId union.
    const synthetic = so.pillars.find((p) => (p.pillar.id as string) === "so.patents");
    expect(synthetic).toBeDefined();
    expect(synthetic?.synthetic).toBe(true);
    expect(synthetic?.factors.map((f) => f.factor.signalId)).toEqual(["so.patents.families"]);
    // Every stored factor appears exactly once in the tree.
    const rendered = tree.dimensions.flatMap((d) => d.pillars.flatMap((p) => p.factors.map((f) => f.factor.signalId)));
    expect(rendered.sort()).toEqual(storedResult().factors.map((f) => f.signalId).sort());
  });

  it("computes the DC multiplier per §7.1 (0.5 + 0.5·DC)", () => {
    expect(dcMultiplier(0)).toBe(0.5);
    expect(dcMultiplier(1)).toBe(1);
    expect(dcMultiplier(0.63)).toBeCloseTo(0.815, 10);
    const tree = buildEvidenceTree(storedResult(), META);
    expect(tree.multiplier).toBeCloseTo(0.815, 10);
  });

  it("keeps stored flag order and total factor count on the tree root", () => {
    const tree = buildEvidenceTree(storedResult(), META);
    expect(tree.flags.map((f) => f.id)).toEqual(["warn.cp.age_single_source"]);
    expect(tree.totalFactors).toBe(6);
  });
});
