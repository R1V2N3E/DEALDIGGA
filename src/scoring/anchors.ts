import { clamp } from "@/lib/format";

/**
 * Piecewise-linear anchor normalization (evaluation framework §2.2).
 * Anchors are `[value, score]` pairs sorted by value ascending; values are
 * clamped at both ends, direction is implied by the anchor shape.
 */
export type Anchor = readonly [value: number, score: number];

export function piecewise(value: number, anchors: readonly Anchor[]): number {
  if (anchors.length === 0) return 0;
  if (value <= anchors[0][0]) return anchors[0][1];
  const last = anchors[anchors.length - 1];
  if (value >= last[0]) return last[1];
  for (let i = 1; i < anchors.length; i++) {
    const [v1, s1] = anchors[i - 1];
    const [v2, s2] = anchors[i];
    if (value <= v2) {
      if (v2 === v1) return s2;
      const t = (value - v1) / (v2 - v1);
      return s1 + t * (s2 - s1);
    }
  }
  return last[1];
}

/**
 * Band-shaped anchors for the thesis profit band (framework §3.1.2,
 * aq.fin.profit_level): center → 100, edges → 80, 0.7×min → 55,
 * 0.5×min → 30, ≥1.5×max → 60 (affordability decay).
 */
export function profitBandAnchors(min?: number, max?: number): Anchor[] {
  if (min !== undefined && max !== undefined && max > min) {
    const center = (min + max) / 2;
    return [
      [0.4 * min, 18],
      [0.5 * min, 30],
      [0.7 * min, 55],
      [min, 80],
      [center, 100],
      [max, 80],
      [1.5 * max, 60],
    ];
  }
  if (min !== undefined) {
    // Open-ended band: rises through the floor, saturates at 2× the floor.
    return [
      [0.4 * min, 18],
      [0.5 * min, 30],
      [0.7 * min, 55],
      [min, 80],
      [2 * min, 100],
    ];
  }
  if (max !== undefined && max > 0) {
    // Ceiling-only band: inside is fine, decays above the ceiling.
    return [
      [0.5 * max, 100],
      [max, 80],
      [1.5 * max, 60],
    ];
  }
  return [];
}

export { clamp };
