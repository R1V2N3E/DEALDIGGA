import type {
  DealScoreResult,
  DimensionScore,
  FactorEvidence,
  PillarScore,
  ScoreFlag,
} from "@/lib/types";

/**
 * Evidence-tree view model (R-04, ux charter U2/U3, framework §7.5).
 *
 * Builds the DealScore → dimension → pillar → factor hierarchy strictly from
 * a *stored* DealScoreResult — no recomputation, no new claims (ai charter
 * §2.4: explanations only restate engine evidence). Registry metadata, when
 * supplied AND matching the stored framework version, only *names* what is
 * missing; the missing-weight arithmetic always comes from the stored
 * coverage numbers. Unknown pillar/factor kinds from future framework
 * versions render generically instead of being dropped.
 */

export interface FactorNode {
  /** Stored §7.5 evidence entry, rendered verbatim. */
  factor: FactorEvidence;
  /** Result-level flags raised by this factor (gate > cap > warn order kept). */
  flags: ScoreFlag[];
}

/** A factor the engine declared but could not score (missing inputs). */
export interface MissingFactor {
  signalId: string;
  label: string;
  /** Declared (pre-renormalization) weight within the pillar. */
  weight: number;
  /** Documented input paths that were unavailable. */
  missingInputs: string[];
}

export interface PillarNode {
  pillar: PillarScore;
  /** Sorted by contribution, descending. */
  factors: FactorNode[];
  /**
   * Named missing factors — only when registry metadata matching the stored
   * frameworkVersion was supplied; otherwise empty (the % is still honest).
   */
  missing: MissingFactor[];
  /** Share of the pillar's declared factor weight without data, 0–100. */
  missingWeightPct: number;
  /** True when surviving factor weights were renormalized (coverage < 1). */
  renormalized: boolean;
  /** True when this pillar id was absent from stored pillar list (future kind). */
  synthetic?: boolean;
}

export interface DimensionNode {
  dimension: DimensionScore;
  pillars: PillarNode[];
}

export interface EvidenceTree {
  dimensions: DimensionNode[];
  /** Composite multiplier 0.5 + 0.5·DC (framework §7.1). */
  multiplier: number;
  totalFactors: number;
  /** Flags in stored order (gate > cap > warn). */
  flags: ScoreFlag[];
}

/**
 * Serializable slice of the scoring signal registry, passed from the server.
 * Built via `registryMetaFromSignals` so lib stays import-free of scoring.
 */
export interface RegistryMeta {
  frameworkVersion: string;
  signals: {
    id: string;
    pillar: string;
    label: string;
    weight: number;
    inputs: string[];
  }[];
}

/** DC multiplier per framework §7.1: fully corroborated → ×1, DC 0 → ×0.5. */
export function dcMultiplier(dc: number): number {
  return 0.5 + 0.5 * dc;
}

interface SignalDeclLike {
  id: string;
  pillar: string;
  label: string;
  weight: number;
  inputs: string[];
}

/** Narrow scoring's SignalDecl[] to the serializable display slice. */
export function registryMetaFromSignals(
  signals: SignalDeclLike[],
  frameworkVersion: string,
): RegistryMeta {
  return {
    frameworkVersion,
    signals: signals.map((s) => ({
      id: s.id,
      pillar: s.pillar,
      label: s.label,
      weight: s.weight,
      inputs: s.inputs,
    })),
  };
}

export function buildEvidenceTree(result: DealScoreResult, meta?: RegistryMeta): EvidenceTree {
  // Missing factors may only be *named* from a registry of the same framework
  // version as the stored result — never re-derive against a drifted registry.
  const metaApplies = meta !== undefined && meta.frameworkVersion === result.frameworkVersion;
  const flagsByFactor = new Map<string, ScoreFlag[]>();
  for (const flag of result.flags) {
    if (!flag.signalId) continue;
    const arr = flagsByFactor.get(flag.signalId) ?? [];
    arr.push(flag);
    flagsByFactor.set(flag.signalId, arr);
  }

  const dimensions: DimensionNode[] = result.dimensions.map((dimension) => {
    const dimFactors = result.factors.filter((f) => f.dimension === dimension.id);
    const knownPillarIds = new Set(dimension.pillars.map((p) => p.id));

    const pillars: PillarNode[] = dimension.pillars.map((pillar) =>
      buildPillarNode(
        pillar,
        dimFactors.filter((f) => f.pillar === pillar.id),
        metaApplies ? meta : undefined,
        false,
      ),
    );

    // Future-proofing: factors whose pillar id is not in the stored pillar
    // list (a newer framework's kind) still render, grouped generically.
    const orphans = dimFactors.filter((f) => !knownPillarIds.has(f.pillar));
    const orphanPillars = new Map<string, FactorEvidence[]>();
    for (const f of orphans) {
      const arr = orphanPillars.get(f.pillar) ?? [];
      arr.push(f);
      orphanPillars.set(f.pillar, arr);
    }
    for (const [pillarId, factors] of orphanPillars) {
      pillars.push(
        buildPillarNode(
          {
            id: pillarId as PillarScore["id"],
            label: pillarId,
            weight: 0,
            effectiveWeight: 0,
            score: 0,
            confidence: 0,
            coverage: 1,
            factorIds: factors.map((f) => f.signalId),
          },
          factors,
          undefined,
          true,
        ),
      );
    }

    return { dimension, pillars };
  });

  return {
    dimensions,
    multiplier: dcMultiplier(result.dataConfidence),
    totalFactors: result.factors.length,
    flags: result.flags,
  };

  function buildPillarNode(
    pillar: PillarScore,
    factors: FactorEvidence[],
    applicableMeta: RegistryMeta | undefined,
    synthetic: boolean,
  ): PillarNode {
    const sorted = [...factors].sort((a, b) => b.contribution - a.contribution);
    const scoredIds = new Set(sorted.map((f) => f.signalId));
    const missing: MissingFactor[] = (applicableMeta?.signals ?? [])
      .filter((s) => s.pillar === pillar.id && !scoredIds.has(s.id))
      .map((s) => ({ signalId: s.id, label: s.label, weight: s.weight, missingInputs: s.inputs }));
    const missingWeightPct = Math.round(Math.max(0, Math.min(1, 1 - pillar.coverage)) * 100);
    return {
      pillar,
      factors: sorted.map((factor) => ({
        factor,
        flags: flagsByFactor.get(factor.signalId) ?? [],
      })),
      missing,
      missingWeightPct,
      renormalized: pillar.coverage < 0.999,
      synthetic: synthetic || undefined,
    };
  }
}
