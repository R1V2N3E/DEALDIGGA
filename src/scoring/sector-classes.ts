/**
 * Curated NACE-based sector classifications feeding three factors:
 * end-market cyclicality (aq.mkt.cyclicality), environmental site-risk
 * base rates (aq.legal.environmental) and German FDI-screening exposure
 * for a non-EU acquirer (cp.regulatory_closing_risk, AWV §55 sector
 * lists). Each map derives a *different* classification from the industry
 * code, so no single fact is double-counted (framework §2.6 note: the
 * same source may answer different questions when the derived facts
 * differ). Longest matching digit-prefix wins.
 */

function digits(code: string): string {
  return code.replace(/[^0-9]/g, "");
}

function longestPrefixMatch<T extends string>(code: string, map: Record<string, T>): T | undefined {
  const target = digits(code);
  let best: { cls: T; len: number } | undefined;
  for (const [prefix, cls] of Object.entries(map)) {
    const p = digits(prefix);
    if (target.startsWith(p) && (best === undefined || p.length > best.len)) {
      best = { cls, len: p.length };
    }
  }
  return best?.cls;
}

// ---------------------------------------------------------------- cyclicality

export type CyclicalityClass = "stable" | "balanced" | "cyclical" | "automotive_ice";

const CYCLICALITY: Record<string, CyclicalityClass> = {
  // stable / counter-cyclical end markets
  "10": "stable", // food
  "21": "stable", // pharma
  "32.5": "stable", // medical devices
  "33": "stable", // repair & maintenance of machinery
  "35": "stable", // utilities
  "36": "stable", // water
  "37": "stable", // sewerage
  "38": "stable", // waste
  "86": "stable", // health
  "25.4": "stable", // weapons (defence budgets)
  "30.3": "stable", // aerospace (long cycles, defence-adjacent)
  "30.4": "stable", // military vehicles
  // cyclical end markets
  "41": "cyclical", // construction of buildings
  "42": "cyclical", // civil engineering
  "43": "cyclical", // specialised construction
  "23.6": "cyclical", // concrete
  "16": "cyclical", // wood/construction inputs
  "55": "cyclical", // accommodation
  "56": "cyclical", // food service
  "68": "cyclical", // real estate
  "77": "cyclical", // rental & leasing
  // automotive-ICE heavy
  "29": "automotive_ice", // motor vehicles & parts
  "45": "automotive_ice", // trade & repair of motor vehicles
};

export function cyclicalityForIndustry(code: string): CyclicalityClass {
  return longestPrefixMatch(code, CYCLICALITY) ?? "balanced";
}

// ---------------------------------------------------------------- environmental

export type EnvironmentalClass = "high" | "moderate" | "low";

const ENVIRONMENTAL: Record<string, EnvironmentalClass> = {
  "19": "high", // coke & refined petroleum
  "20": "high", // chemicals
  "24": "high", // basic metals / foundries
  "25.5": "high", // forging
  "25.6": "high", // treatment & coating of metals (galvanics)
  "23": "moderate", // glass, ceramics, cement
  "22": "moderate", // rubber & plastics
  "25": "moderate", // fabricated metal (machining)
  "28": "moderate", // machinery
  "29": "moderate",
  "30": "moderate",
  "31": "moderate", // furniture
  "33": "moderate",
  "38": "moderate", // waste handling
  "45.2": "moderate", // vehicle maintenance (solvents, oils)
  "62": "low",
  "63": "low",
  "69": "low",
  "70": "low",
  "71": "low",
  "73": "low",
  "74": "low",
  "82": "low",
};

export function environmentalClassForIndustry(code: string): EnvironmentalClass {
  return longestPrefixMatch(code, ENVIRONMENTAL) ?? "moderate";
}

// ---------------------------------------------------------------- FDI screening

export type FdiClass = "mandatory" | "gray_zone" | "none";

/** AWV §55-style sectoral exposure for a non-EU acquirer. */
const FDI: Record<string, FdiClass> = {
  "25.4": "mandatory", // weapons & ammunition
  "30.3": "mandatory", // air & spacecraft
  "30.4": "mandatory", // military fighting vehicles
  "26.1": "mandatory", // electronic components / semiconductors
  "26.3": "mandatory", // communications equipment
  "35.1": "mandatory", // electricity generation & grids
  "36": "mandatory", // water supply
  "61": "mandatory", // telecommunications
  "26": "gray_zone", // other electronics (dual-use adjacency)
  "62": "gray_zone", // software (case-by-case)
  "63.1": "gray_zone", // data processing / hosting
  "32.5": "gray_zone", // medical devices
  "28.99": "gray_zone", // special-purpose machinery
  "30.2": "gray_zone", // rail
  "20.1": "gray_zone", // industrial chemicals (precursor adjacency)
  "72": "gray_zone", // R&D services
};

export function fdiClassForIndustry(code: string): FdiClass {
  return longestPrefixMatch(code, FDI) ?? "none";
}
