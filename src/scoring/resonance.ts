/**
 * Curated sector-resonance table (evaluation framework §5.3,
 * so.story.market_resonance). Default profile: in-public-2026 — narrative
 * fit for Indian public-market investors (the acquirer's exit route).
 * This is maintained config data, refreshed quarterly; staleness beyond
 * two quarters is a confidence penalty, never a score change.
 */

export const RESONANCE_PROFILE_ID = "in-public-2026";
/** Last editorial refresh of the table below (drives the staleness penalty). */
export const RESONANCE_UPDATED_AT = "2026-07-01";

export type ResonanceHeat = "hot" | "warm" | "cold";

interface ResonanceBand {
  /** NACE/NAF division ("26") or group ("25.4") prefixes, digits only compared. */
  prefixes: string[];
  heat: ResonanceHeat;
  theme: string;
}

/**
 * Thematic map per §5.3: defence & aerospace, electronics/EMS,
 * semiconductors, energy transition, rail/infrastructure,
 * automation/robotics, medtech score hot; adjacent engineering warm;
 * consumer/local services cold. Longest prefix wins.
 */
const BANDS: ResonanceBand[] = [
  { prefixes: ["25.4", "30.3", "30.4", "33.16"], heat: "hot", theme: "defence & aerospace" },
  { prefixes: ["26.1", "26.2", "26.3", "26.4", "26.5", "26.6", "26.7", "26"], heat: "hot", theme: "electronics / semiconductors" },
  { prefixes: ["27.1", "27.2", "27.9", "35.11", "35.12", "35.13"], heat: "hot", theme: "energy transition & grids" },
  { prefixes: ["30.2", "42.12", "52.21"], heat: "hot", theme: "rail & infrastructure" },
  { prefixes: ["28.99", "33.2", "62.01"], heat: "hot", theme: "automation / robotics / industrial software" },
  { prefixes: ["32.5", "21", "26.6"], heat: "hot", theme: "medtech & pharma supply" },
  { prefixes: ["28", "25.6", "25.7", "25.9", "27", "33.1", "33"], heat: "warm", theme: "machinery & precision manufacturing" },
  { prefixes: ["20.1", "22.1", "22.2", "23.4", "24"], heat: "warm", theme: "industrial materials & components" },
  { prefixes: ["62", "63", "71.12", "71.2", "72.1"], heat: "warm", theme: "engineering & technical services" },
  { prefixes: ["35", "38.2", "38.3", "42"], heat: "warm", theme: "utilities, recycling & heavy civil" },
];

const HEAT_SCORE: Record<ResonanceHeat, number> = { hot: 90, warm: 65, cold: 30 };

function digits(code: string): string {
  return code.replace(/[^0-9]/g, "");
}

export interface ResonanceMatch {
  heat: ResonanceHeat;
  score: number;
  theme?: string;
  profile: string;
}

/**
 * Map an industry code (NACE/NAF-compatible) to the resonance profile.
 * Unknown/unmappable industries score cold per the §5.3 anchors
 * ("cold/unmappable → 30") — the *absence* of a code is handled upstream
 * as missing data, never scored here.
 */
export function resonanceForIndustry(code: string): ResonanceMatch {
  const target = digits(code);
  let best: { band: ResonanceBand; len: number } | undefined;
  for (const band of BANDS) {
    for (const prefix of band.prefixes) {
      const p = digits(prefix);
      if (target.startsWith(p) && (best === undefined || p.length > best.len)) {
        best = { band, len: p.length };
      }
    }
  }
  if (!best) return { heat: "cold", score: HEAT_SCORE.cold, profile: RESONANCE_PROFILE_ID };
  return {
    heat: best.band.heat,
    score: HEAT_SCORE[best.band.heat],
    theme: best.band.theme,
    profile: RESONANCE_PROFILE_ID,
  };
}

/** Staleness > 2 quarters → confidence penalty factor (§5.3 red flag). */
export function resonanceStalenessPenalty(asOf: Date): number {
  const updated = new Date(RESONANCE_UPDATED_AT).getTime();
  const months = (asOf.getTime() - updated) / (30.44 * 24 * 3600 * 1000);
  return months > 6 ? 0.75 : 1;
}
