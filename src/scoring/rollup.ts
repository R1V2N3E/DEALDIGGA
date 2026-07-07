import type {
  BuyBox,
  DealScoreResult,
  DimensionId,
  DimensionScore,
  FactorEvidence,
  NormalizedCompany,
  PillarScore,
  ScoreFlag,
  Tier,
} from "@/lib/types";
import { clamp } from "@/lib/format";
import { toEur } from "@/lib/fx";
import {
  buildContext,
  DIMENSION_LABELS,
  PILLARS,
  SIGNALS,
  type SignalContext,
  type SignalOutcome,
} from "./registry";

/**
 * DealScore roll-up (evaluation framework §2.1, §6.3, §7):
 *
 *   factor scores → pillar (weights renormalized over available factors)
 *     → dimension (renormalized over available pillars)
 *       → DealScore_raw = Σ dimension weight × dimension score
 *         → DealScore = round(raw × (0.5 + 0.5·DC))
 *
 * PreScore screens (§9.1) and hard gates (§7.2) are evaluated before any
 * ranking output exists; the stand-out screen S1 and the confidence floor
 * D1 route results to parked/enrich states instead of ranking.
 */

export const FRAMEWORK_VERSION = "1.0";
export const DEFAULT_STAND_OUT_MIN = 35;
export const DEFAULT_DC_MIN = 0.35;
/** A dimension missing >40% of its weight is LOW_COVERAGE (§2.3). */
const LOW_COVERAGE_THRESHOLD = 0.6;

const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;
const round3 = (n: number) => Math.round(n * 1000) / 1000;

// ---------------------------------------------------------------- screens

interface ScreenFailure {
  id: string;
  reason: string;
}

function normalizeCode(code: string): string {
  return code.replace(/[^0-9A-Z]/gi, "").toUpperCase();
}

/**
 * PreScore screen (§9.1 stage 1): cheap class-A checks. Fails only on a
 * DEFINITE mismatch — unknown values pass (missing data is an enrichment
 * problem, never a fail; §1.2).
 */
function evaluateScreens(nc: NormalizedCompany, buyBox: BuyBox, companyAgeYears?: number): ScreenFailure[] {
  const failures: ScreenFailure[] = [];

  if (buyBox.countries.length > 0 && !buyBox.countries.includes(nc.country)) {
    failures.push({
      id: "screen.region",
      reason: `${nc.country} is outside the thesis geographies (${buyBox.countries.join(", ")})`,
    });
  }

  const industryCode = nc.industry?.value.code;
  const industryLabel = nc.industry?.value.label;
  if ((buyBox.naceCodes.length > 0 || buyBox.keywords.length > 0) && (industryCode || industryLabel)) {
    const codeMatch =
      industryCode !== undefined &&
      buyBox.naceCodes.some((p) => normalizeCode(industryCode).startsWith(normalizeCode(p)));
    const haystack = [nc.name.value, industryLabel, nc.description?.value]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    const keywordHit = buyBox.keywords.some((k) => haystack.includes(k.toLowerCase()));
    if (!codeMatch && !keywordHit) {
      failures.push({
        id: "screen.sector",
        reason: `Registered sector ${industryCode ?? industryLabel} matches neither the thesis NACE prefixes nor its keywords`,
      });
    }
  }

  const emp = nc.employees?.value;
  if (emp && (buyBox.employeesMin !== undefined || buyBox.employeesMax !== undefined)) {
    const lo = emp.count ?? emp.min;
    const hi = emp.count ?? emp.max ?? emp.min;
    if (lo !== undefined && hi !== undefined) {
      const min = buyBox.employeesMin ?? -Infinity;
      const max = buyBox.employeesMax ?? Infinity;
      if (hi < min || lo > max) {
        failures.push({
          id: "screen.size",
          reason: `Headcount ${lo === hi ? lo : `${lo}–${hi}`} is outside the thesis band ${buyBox.employeesMin ?? 0}–${buyBox.employeesMax ?? "∞"}`,
        });
      }
    }
  }

  if (buyBox.revenueMinEur !== undefined || buyBox.revenueMaxEur !== undefined) {
    const fy = nc.financials?.years?.slice().sort((a, b) => b.year - a.year)[0];
    const rev = fy && fy.revenue !== undefined ? toEur(fy.revenue, fy.currency) : undefined;
    if (rev !== undefined) {
      const min = buyBox.revenueMinEur ?? -Infinity;
      const max = buyBox.revenueMaxEur ?? Infinity;
      if (rev < min || rev > max) {
        failures.push({
          id: "screen.revenue",
          reason: `Filed revenue ≈ €${Math.round(rev / 1_000_000)}M is outside the thesis band`,
        });
      }
    }
  }

  if (
    buyBox.minCompanyAgeYears !== undefined &&
    companyAgeYears !== undefined &&
    companyAgeYears < buyBox.minCompanyAgeYears
  ) {
    failures.push({
      id: "screen.company_age",
      reason: `Company is ~${companyAgeYears} years old, below the thesis minimum of ${buyBox.minCompanyAgeYears}`,
    });
  }

  return failures;
}

// ---------------------------------------------------------------- gates

/** Hard gates (§7.2). G2 (sanctions) and G4 (ask) declare their inputs as
 * not yet collected and can never fire until those sources exist. */
function evaluateGates(
  ctx: SignalContext,
  factorById: Map<string, { outcome: SignalOutcome }>,
): ScoreFlag[] {
  const gates: ScoreFlag[] = [];

  const status = ctx.nc.status?.value;
  if (status !== undefined && status !== "active") {
    gates.push({
      id: "G1",
      severity: "gate",
      label: "Registry inactive / winding down",
      detail: `Registry status is "${status}" — the entity is not an acquirable going concern (insolvency-register cross-check not yet collected)`,
    });
  }

  const min = ctx.buyBox.profitMinEur;
  if (min !== undefined) {
    const profitFactor = factorById.get("aq.fin.profit_level");
    if (profitFactor) {
      const o = profitFactor.outcome;
      const floor = 0.4 * min;
      const high = o.interval ? o.interval[1] : typeof o.value === "number" ? o.value : undefined;
      // A gate fires only when the ENTIRE interval is on the failing side (§2.3).
      if (high !== undefined && high < floor) {
        gates.push({
          id: "G3",
          severity: "gate",
          label: "Profit below buy-box floor",
          detail: `${o.estimated ? "Estimated profit interval" : "Filed profit"} tops out below 0.4× the thesis floor (${Math.round(floor).toLocaleString("en-GB")} EUR) — out of buy-box`,
          signalId: "aq.fin.profit_level",
        });
      }
    }
  }

  const excluded = ctx.buyBox.naceCodesExclude ?? [];
  const industryCode = ctx.nc.industry?.value.code;
  if (excluded.length > 0 && industryCode) {
    const hit = excluded.find((p) => normalizeCode(industryCode).startsWith(normalizeCode(p)));
    if (hit) {
      gates.push({
        id: "G5",
        severity: "gate",
        label: "Excluded sector",
        detail: `Registered sector ${industryCode} matches the thesis exclusion "${hit}"`,
      });
    }
  }

  return gates;
}

// ---------------------------------------------------------------- roll-up

export function computeDealScore(
  nc: NormalizedCompany,
  buyBox: BuyBox,
  asOf = new Date(),
  thesisVersion?: string,
): DealScoreResult {
  const ctx = buildContext(nc, buyBox, asOf);
  const asOfIso = asOf.toISOString();

  // ---- PreScore screens (§9.1): definite mismatches never reach scoring.
  const screenFailures = evaluateScreens(nc, buyBox, ctx.companyAgeYears);
  if (screenFailures.length > 0) {
    return {
      status: "screened_out",
      statusReason: screenFailures.map((f) => f.reason).join("; "),
      dataConfidence: 0,
      dimensions: [],
      factors: [],
      flags: [],
      frameworkVersion: FRAMEWORK_VERSION,
      thesisVersion,
      asOf: asOfIso,
    };
  }

  // ---- Factor evaluation: missing inputs exclude the factor (§1.2).
  const evaluated = new Map<string, { outcome: SignalOutcome }>();
  for (const decl of SIGNALS) {
    const outcome = decl.compute(ctx);
    if (outcome) evaluated.set(decl.id, { outcome });
  }

  // ---- Hard gates first (§7.2): disqualified leads get no ranking output.
  const flags: ScoreFlag[] = [];
  const gates = evaluateGates(ctx, evaluated);

  // ---- Pillar roll-up with renormalization + caps.
  const factors: FactorEvidence[] = [];
  const pillarScores: PillarScore[] = [];

  for (const pillar of PILLARS) {
    const decls = SIGNALS.filter((s) => s.pillar === pillar.id);
    const available = decls.filter((d) => evaluated.has(d.id));
    const availableWeight = available.reduce((a, d) => a + d.weight, 0);
    // DC contribution uses ORIGINAL weights — missing factors contribute 0 (§6.3).
    const pillarConfidence = decls.reduce(
      (a, d) => a + d.weight * (evaluated.get(d.id)?.outcome.confidence ?? 0),
      0,
    );

    if (available.length === 0 || availableWeight <= 0) {
      pillarScores.push({
        id: pillar.id,
        label: pillar.label,
        weight: pillar.weight,
        effectiveWeight: 0,
        score: 0,
        confidence: round3(pillarConfidence),
        coverage: 0,
        factorIds: [],
      });
      continue;
    }

    let pillarCapMax: number | undefined;
    let score = 0;
    for (const decl of available) {
      const { outcome } = evaluated.get(decl.id)!;
      const effectiveWeight = decl.weight / availableWeight;
      const contribution = effectiveWeight * outcome.score;
      score += contribution;

      const factorFlagIds: string[] = [];
      for (const cap of outcome.caps ?? []) {
        factorFlagIds.push(cap.flagId);
        flags.push({ id: cap.flagId, severity: "cap", label: cap.label, detail: cap.detail, signalId: decl.id });
        if (cap.scope === "pillar") pillarCapMax = Math.min(pillarCapMax ?? Infinity, cap.max);
      }
      for (const warn of outcome.warns ?? []) {
        factorFlagIds.push(warn.flagId);
        flags.push({ id: warn.flagId, severity: "warn", label: warn.label, detail: warn.detail, signalId: decl.id });
      }

      factors.push({
        signalId: decl.id,
        dimension: decl.dimension,
        pillar: decl.pillar,
        label: decl.label,
        inputs: outcome.inputs,
        value: outcome.value,
        score: Math.round(outcome.score),
        weight: decl.weight,
        effectiveWeight: round3(effectiveWeight),
        contribution: round1(contribution),
        confidence: round2(outcome.confidence),
        reason: outcome.reason,
        provenance: outcome.provenance,
        flags: factorFlagIds,
        estimated: outcome.estimated,
        interval: outcome.interval,
        estimationMethod: outcome.estimationMethod,
      });
    }

    if (pillarCapMax !== undefined) score = Math.min(score, pillarCapMax);

    pillarScores.push({
      id: pillar.id,
      label: pillar.label,
      weight: pillar.weight,
      effectiveWeight: 0, // set during dimension roll-up
      score: Math.round(score),
      confidence: round3(pillarConfidence),
      coverage: round3(availableWeight),
      factorIds: available.map((d) => d.id),
    });
  }

  // ---- Dimension roll-up (renormalized over available pillars) + caps.
  const dimensionCaps = new Map<DimensionId, number>();
  for (const f of factors) {
    const { outcome } = evaluated.get(f.signalId)!;
    for (const cap of outcome.caps ?? []) {
      if (cap.scope === "dimension") {
        dimensionCaps.set(f.dimension, Math.min(dimensionCaps.get(f.dimension) ?? Infinity, cap.max));
      }
    }
  }

  const dimensions: DimensionScore[] = [];
  for (const dim of ["aq", "cp", "so"] as const) {
    const pillars = pillarScores.filter((p) => PILLARS.find((d) => d.id === p.id)!.dimension === dim);
    const withData = pillars.filter((p) => p.coverage > 0);
    const availablePillarWeight = withData.reduce((a, p) => a + p.weight, 0);

    // DC_dimension over ORIGINAL pillar weights (§6.3).
    const confidence = pillars.reduce((a, p) => a + p.weight * p.confidence, 0);
    const coverage = pillars.reduce((a, p) => a + p.weight * p.coverage, 0);

    let score: number | undefined;
    if (withData.length > 0 && availablePillarWeight > 0) {
      let s = 0;
      for (const p of withData) {
        p.effectiveWeight = round3(p.weight / availablePillarWeight);
        s += (p.weight / availablePillarWeight) * p.score;
      }
      const cap = dimensionCaps.get(dim);
      if (cap !== undefined && s > cap) s = cap;
      score = Math.round(s);
    }

    dimensions.push({
      id: dim,
      label: DIMENSION_LABELS[dim],
      weight: buyBox.weights[dim],
      score,
      confidence: round2(confidence),
      coverage: round2(coverage),
      lowCoverage: coverage < LOW_COVERAGE_THRESHOLD,
      pillars,
    });
  }

  // ---- DataConfidence (§6.3): dimension weights, missing contribute 0.
  const totalDimWeight = dimensions.reduce((a, d) => a + d.weight, 0) || 1;
  const dataConfidence = round2(
    dimensions.reduce((a, d) => a + (d.weight / totalDimWeight) * d.confidence, 0),
  );

  // Order flags gate > cap > warn for display (§5 FlagChip rule).
  const severityRank = { gate: 0, cap: 1, warn: 2 } as const;
  const allFlags = [...gates, ...flags].sort((a, b) => severityRank[a.severity] - severityRank[b.severity]);

  if (gates.length > 0) {
    return {
      status: "disqualified",
      statusReason: gates.map((g) => g.label).join("; "),
      dataConfidence,
      dimensions,
      factors,
      flags: allFlags,
      frameworkVersion: FRAMEWORK_VERSION,
      thesisVersion,
      asOf: asOfIso,
    };
  }

  // ---- Composite (§7.1), renormalized over dimensions that have data.
  const scoredDims = dimensions.filter((d) => d.score !== undefined);
  const scoredWeight = scoredDims.reduce((a, d) => a + d.weight, 0);
  const dealScoreRaw =
    scoredWeight > 0
      ? round1(scoredDims.reduce((a, d) => a + (d.weight / scoredWeight) * (d.score as number), 0))
      : undefined;
  const dealScore =
    dealScoreRaw !== undefined
      ? Math.round(clamp(dealScoreRaw * (0.5 + 0.5 * dataConfidence), 0, 100))
      : undefined;
  const tier: Tier | undefined =
    dealScore === undefined ? undefined : dealScore >= 75 ? "A" : dealScore >= 60 ? "B" : dealScore >= 45 ? "C" : "D";

  // ---- Screens S1 / D1 (§7.2).
  const so = dimensions.find((d) => d.id === "so")!;
  const standOutMin = buyBox.standOutMin ?? DEFAULT_STAND_OUT_MIN;
  const dcMin = buyBox.dcMin ?? DEFAULT_DC_MIN;

  const base = {
    dealScore,
    dealScoreRaw,
    tier,
    dataConfidence,
    dimensions,
    factors,
    flags: allFlags,
    frameworkVersion: FRAMEWORK_VERSION,
    thesisVersion,
    asOf: asOfIso,
  };

  // S1 fires only on an adequately-covered SO — parking a lead on missing
  // data would score unknown as bad (§1.2). Low-coverage SO routes to
  // enrichment via D1 instead.
  if (so.score !== undefined && !so.lowCoverage && so.score < standOutMin) {
    base.flags = [
      {
        id: "S1",
        severity: "gate",
        label: "Stand-out screen failed",
        detail: `StandOutQuality ${so.score} is below the thesis stand-out minimum of ${standOutMin} — parked, reviewable`,
      },
      ...base.flags,
    ];
    return {
      status: "stand_out_fail",
      statusReason: `StandOutQuality ${so.score} < ${standOutMin} (stand-out screen S1)`,
      ...base,
    };
  }

  const lowCoverageDims = dimensions.filter((d) => d.lowCoverage).map((d) => d.label);
  if (dataConfidence < dcMin || lowCoverageDims.length > 0) {
    return {
      status: "enrich",
      statusReason:
        dataConfidence < dcMin
          ? `DataConfidence ${dataConfidence.toFixed(2)} is below the ${dcMin.toFixed(2)} ranking floor (D1) — routed to enrichment`
          : `Low evidence coverage on ${lowCoverageDims.join(", ")} (D1) — routed to enrichment`,
      ...base,
    };
  }

  return { status: "ranked", ...base };
}
