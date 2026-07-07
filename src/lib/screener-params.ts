import type {
  DimensionId,
  FactorEvidence,
  ScoreFlag,
  ScoreStatus,
  Tier,
} from "@/lib/types";

/**
 * Screener URL-state contract (ux charter §3 S6): every piece of filter,
 * sort, column-set and search state serializes to searchParams so the page
 * is fully reproducible from its URL. Unknown or malformed params are
 * ignored, never fatal. Shared by the API route, the server page, the
 * client component and tests — keep this module free of server/db imports.
 */

// ------------------------------------------------------------- column sets

export type ColumnSetId = "overview" | "financial" | "succession" | "standout";

export const COLUMN_SET_IDS: ColumnSetId[] = ["overview", "financial", "succession", "standout"];

export type ScreenerSortId =
  | "name"
  | "country"
  | "region"
  | "industry"
  | "employees"
  | "dealScore"
  | "raw"
  | "status"
  | "aq"
  | "cp"
  | "so"
  | "dc"
  | "profit"
  | "revenue"
  | "ebitda"
  | "margin"
  | "equityRatio"
  | "flags"
  | "ownerAge"
  | "tenure"
  | "recent"
  // factor-backed sorts (SQL orders by the factor's stored evidence score)
  | "trend"
  | "marginPeers"
  | "leverage"
  | "successor"
  | "forSale"
  | "stagnation"
  | "channel"
  | "patents"
  | "rnd"
  | "certs"
  | "niche"
  | "story"
  | "resonance";

/** Sort id → signalId whose evidence score orders the column (see registry). */
export const FACTOR_SORTS: Partial<Record<ScreenerSortId, string>> = {
  trend: "aq.fin.profit_trend",
  marginPeers: "aq.fin.margin_vs_peers",
  leverage: "aq.fin.leverage_liabilities",
  successor: "cp.no_successor_visible",
  forSale: "cp.for_sale_signals",
  stagnation: "cp.stagnation",
  channel: "cp.channel",
  patents: "so.tech.patent_portfolio",
  rnd: "so.tech.rnd_intensity",
  certs: "so.diff.certification_depth",
  niche: "so.diff.niche_leadership",
  resonance: "so.story.market_resonance",
};

/** Sort id → pillar id (score read from the stored dimension tree). */
export const PILLAR_SORTS: Partial<Record<ScreenerSortId, string>> = {
  story: "so.story",
};

export interface ScreenerColumnMeta {
  id: string;
  label: string;
  /** Full name for abbreviated headers (U8 expansion on hover). */
  title?: string;
  width: number;
  numeric?: boolean;
  sort?: ScreenerSortId;
  /** Pinned columns render in every set and cannot be removed (S3). */
  pinned?: boolean;
}

export const PINNED_COLUMNS: ScreenerColumnMeta[] = [
  { id: "company", label: "Company", width: 264, sort: "name", pinned: true },
  { id: "dealScore", label: "DealScore", width: 116, numeric: true, sort: "dealScore", pinned: true },
  { id: "dims", label: "AQ / CP / SO", title: "AcquisitionQuality / CloseProbability / StandOutQuality", width: 118, sort: "raw", pinned: true },
  { id: "status", label: "Status", width: 128, sort: "status", pinned: true },
];

export const COLUMN_SETS: Record<ColumnSetId, { label: string; columns: ScreenerColumnMeta[] }> = {
  overview: {
    label: "Overview",
    columns: [
      { id: "ebitda", label: "EBITDA (est.)", width: 116, numeric: true, sort: "ebitda" },
      { id: "employees", label: "Employees", width: 92, numeric: true, sort: "employees" },
      { id: "region", label: "Region", width: 120, sort: "region" },
      { id: "industry", label: "Industry", width: 190, sort: "industry" },
      { id: "flags", label: "Top flags", width: 180, sort: "flags" },
    ],
  },
  financial: {
    label: "Financial",
    columns: [
      { id: "revenue", label: "Revenue", width: 108, numeric: true, sort: "revenue" },
      { id: "ebitda", label: "EBITDA (est.)", width: 116, numeric: true, sort: "ebitda" },
      { id: "margin", label: "Margin", width: 86, numeric: true, sort: "margin" },
      { id: "marginPeers", label: "vs peers", title: "Net margin vs sector benchmark band", width: 118, sort: "marginPeers" },
      { id: "trend", label: "Trend", width: 100, numeric: true, sort: "trend" },
      { id: "equityRatio", label: "Equity ratio", width: 100, numeric: true, sort: "equityRatio" },
      { id: "leverage", label: "Leverage", width: 150, sort: "leverage" },
    ],
  },
  succession: {
    label: "Succession",
    columns: [
      { id: "ownerAge", label: "Owner age", width: 100, numeric: true, sort: "ownerAge" },
      { id: "tenure", label: "Tenure", width: 88, numeric: true, sort: "tenure" },
      { id: "successor", label: "Successor signal", width: 200, sort: "successor" },
      { id: "forSale", label: "For-sale signal", width: 140, sort: "forSale" },
      { id: "stagnation", label: "Stagnation", width: 116, sort: "stagnation" },
      { id: "channel", label: "Channel", width: 108, sort: "channel" },
    ],
  },
  standout: {
    label: "Stand-out",
    columns: [
      { id: "patents", label: "Patents", width: 96, sort: "patents" },
      { id: "rnd", label: "R&D", title: "R&D intensity signals", width: 104, sort: "rnd" },
      { id: "certs", label: "Certifications", width: 136, sort: "certs" },
      { id: "niche", label: "Niche leadership", width: 150, sort: "niche" },
      { id: "story", label: "Story", title: "Equity-story pillar score", width: 88, numeric: true, sort: "story" },
      { id: "resonance", label: "Resonance", title: "Market resonance", width: 112, sort: "resonance" },
    ],
  },
};

export function columnsForSet(set: ColumnSetId, visible?: string[]): ScreenerColumnMeta[] {
  const optional = COLUMN_SETS[set].columns.filter(
    (c) => visible === undefined || visible.includes(c.id),
  );
  return [...PINNED_COLUMNS, ...optional];
}

// ------------------------------------------------------------------ bands

export interface Band {
  id: string;
  label: string;
  /** Inclusive lower bound; undefined = open. */
  min?: number;
  /** Exclusive upper bound; undefined = open. */
  max?: number;
}

/** Yearly profit basis (net income, EUR-approximate) bands. */
export const PROFIT_BANDS: Band[] = [
  { id: "loss", label: "Loss-making", max: 0 },
  { id: "0-250k", label: "€0–€250K", min: 0, max: 250_000 },
  { id: "250k-500k", label: "€250K–€500K", min: 250_000, max: 500_000 },
  { id: "500k-1m", label: "€500K–€1M", min: 500_000, max: 1_000_000 },
  { id: "1m-3m", label: "€1M–€3M", min: 1_000_000, max: 3_000_000 },
  { id: "3m+", label: "€3M+", min: 3_000_000 },
  { id: "unknown", label: "No filed profit", },
];

/** Oldest registered active officer, approximate age. */
export const OWNER_AGE_BANDS: Band[] = [
  { id: "lt50", label: "Under 50", max: 50 },
  { id: "50-54", label: "50–54", min: 50, max: 55 },
  { id: "55-59", label: "55–59", min: 55, max: 60 },
  { id: "60-64", label: "60–64", min: 60, max: 65 },
  { id: "65p", label: "65+", min: 65 },
  { id: "unknown", label: "No officer age" },
];

export const EMPLOYEE_BANDS: Band[] = [
  { id: "1-9", label: "1–9", min: 1, max: 10 },
  { id: "10-24", label: "10–24", min: 10, max: 25 },
  { id: "25-49", label: "25–49", min: 25, max: 50 },
  { id: "50-99", label: "50–99", min: 50, max: 100 },
  { id: "100-249", label: "100–249", min: 100, max: 250 },
  { id: "250+", label: "250+", min: 250 },
  { id: "unknown", label: "No headcount" },
];

export const SCREENER_STATUSES: { id: string; label: string }[] = [
  { id: "ranked", label: "Ranked" },
  { id: "enrich", label: "In enrichment" },
  { id: "stand_out_fail", label: "Parked — stand-out" },
  { id: "disqualified", label: "Disqualified" },
  { id: "screened_out", label: "Out of scope" },
  { id: "unscored", label: "Not scored yet" },
];

export const TIERS: Tier[] = ["A", "B", "C", "D"];

// ------------------------------------------------------------------ state

export type SortDir = "asc" | "desc";
export type Density = "default" | "compact";

export interface ScreenerState {
  thesis?: number;
  q: string;
  countries: string[];
  /** NACE 2-digit division prefixes. */
  sectors: string[];
  /** ScoreStatus values plus "unscored". */
  statuses: string[];
  tiers: Tier[];
  scoreMin?: number;
  scoreMax?: number;
  dcMin?: number;
  dcMax?: number;
  profitBands: string[];
  ownerAgeBands: string[];
  empBands: string[];
  /** Engine flag ids (gate/cap/warn); presence = any selected flag raised. */
  flags: string[];
  sort: ScreenerSortId;
  dir: SortDir;
  set: ColumnSetId;
  /** Visible optional columns of the active set; undefined = set default. */
  cols?: string[];
  density: Density;
}

export const DEFAULT_STATE: ScreenerState = {
  q: "",
  countries: [],
  sectors: [],
  statuses: [],
  tiers: [],
  profitBands: [],
  ownerAgeBands: [],
  empBands: [],
  flags: [],
  sort: "dealScore",
  dir: "desc",
  set: "overview",
  density: "default",
};

const ALL_SORT_IDS: ScreenerSortId[] = [
  "name", "country", "region", "industry", "employees", "dealScore", "raw", "status",
  "aq", "cp", "so", "dc", "profit", "revenue", "ebitda", "margin", "equityRatio",
  "flags", "ownerAge", "tenure", "recent", "trend", "marginPeers", "leverage",
  "successor", "forSale", "stagnation", "channel", "patents", "rnd", "certs",
  "niche", "story", "resonance",
];

function csv(value: string | null): string[] {
  if (!value) return [];
  return [...new Set(value.split(",").map((v) => v.trim()).filter(Boolean))];
}

function num(value: string | null, lo: number, hi: number): number | undefined {
  if (value === null || value.trim() === "") return undefined;
  const n = Number(value);
  if (!Number.isFinite(n)) return undefined;
  return Math.min(hi, Math.max(lo, n));
}

function oneOf<T extends string>(value: string | null, allowed: readonly T[]): T | undefined {
  return allowed.includes(value as T) ? (value as T) : undefined;
}

/**
 * Parse searchParams into ScreenerState. Tolerant by contract (S6):
 * unknown params, unknown enum members and malformed numbers are dropped.
 * Legacy discovery-page params (thesisId, minScore) stay readable.
 */
export function parseScreenerParams(sp: URLSearchParams): ScreenerState {
  const statusIds = SCREENER_STATUSES.map((s) => s.id);
  const thesisRaw = sp.get("thesis") ?? sp.get("thesisId");
  const thesis = thesisRaw && /^\d+$/.test(thesisRaw) ? Number(thesisRaw) : undefined;
  const set = oneOf(sp.get("set"), COLUMN_SET_IDS) ?? DEFAULT_STATE.set;
  const colsRaw = sp.get("cols");
  const setColumnIds = COLUMN_SETS[set].columns.map((c) => c.id);
  const cols = colsRaw === null ? undefined : csv(colsRaw).filter((c) => setColumnIds.includes(c));
  return {
    thesis,
    q: sp.get("q") ?? "",
    countries: csv(sp.get("country")).map((c) => c.toUpperCase()).filter((c) => /^[A-Z]{2}$/.test(c)),
    sectors: csv(sp.get("sector")).filter((s) => /^\d{2}$/.test(s) || s === "unknown"),
    statuses: csv(sp.get("status")).filter((s) => statusIds.includes(s)),
    tiers: csv(sp.get("tier")).map((t) => t.toUpperCase()).filter((t): t is Tier => (TIERS as string[]).includes(t)),
    scoreMin: num(sp.get("smin"), 0, 100) ?? num(sp.get("minScore"), 0, 100),
    scoreMax: num(sp.get("smax"), 0, 100),
    dcMin: num(sp.get("dcmin"), 0, 1),
    dcMax: num(sp.get("dcmax"), 0, 1),
    profitBands: csv(sp.get("profit")).filter((b) => PROFIT_BANDS.some((x) => x.id === b)),
    ownerAgeBands: csv(sp.get("age")).filter((b) => OWNER_AGE_BANDS.some((x) => x.id === b)),
    empBands: csv(sp.get("emp")).filter((b) => EMPLOYEE_BANDS.some((x) => x.id === b)),
    flags: csv(sp.get("flag")),
    sort: oneOf(sp.get("sort"), ALL_SORT_IDS) ?? DEFAULT_STATE.sort,
    dir: oneOf(sp.get("dir"), ["asc", "desc"] as const) ?? DEFAULT_STATE.dir,
    set,
    cols,
    density: oneOf(sp.get("density"), ["default", "compact"] as const) ?? DEFAULT_STATE.density,
  };
}

/** Serialize state to searchParams, omitting defaults (clean shareable URLs). */
export function serializeScreenerParams(state: ScreenerState): URLSearchParams {
  const sp = new URLSearchParams();
  if (state.thesis !== undefined) sp.set("thesis", String(state.thesis));
  if (state.q) sp.set("q", state.q);
  if (state.countries.length) sp.set("country", state.countries.join(","));
  if (state.sectors.length) sp.set("sector", state.sectors.join(","));
  if (state.statuses.length) sp.set("status", state.statuses.join(","));
  if (state.tiers.length) sp.set("tier", state.tiers.join(","));
  if (state.scoreMin !== undefined) sp.set("smin", String(state.scoreMin));
  if (state.scoreMax !== undefined) sp.set("smax", String(state.scoreMax));
  if (state.dcMin !== undefined) sp.set("dcmin", String(state.dcMin));
  if (state.dcMax !== undefined) sp.set("dcmax", String(state.dcMax));
  if (state.profitBands.length) sp.set("profit", state.profitBands.join(","));
  if (state.ownerAgeBands.length) sp.set("age", state.ownerAgeBands.join(","));
  if (state.empBands.length) sp.set("emp", state.empBands.join(","));
  if (state.flags.length) sp.set("flag", state.flags.join(","));
  if (state.sort !== DEFAULT_STATE.sort) sp.set("sort", state.sort);
  if (state.dir !== DEFAULT_STATE.dir) sp.set("dir", state.dir);
  if (state.set !== DEFAULT_STATE.set) sp.set("set", state.set);
  if (state.cols !== undefined) sp.set("cols", state.cols.join(","));
  if (state.density !== DEFAULT_STATE.density) sp.set("density", state.density);
  return sp;
}

/** Stable cache key for a filter+sort combination (page cache invalidation). */
export function screenerQueryKey(state: ScreenerState): string {
  const sp = serializeScreenerParams(state);
  sp.delete("set");
  sp.delete("cols");
  sp.delete("density");
  sp.sort();
  return sp.toString();
}

/** Count of active filter facets (badge on the rail toggle). */
export function activeFilterCount(state: ScreenerState): number {
  return (
    (state.q ? 1 : 0) +
    state.countries.length +
    state.sectors.length +
    state.statuses.length +
    state.tiers.length +
    (state.scoreMin !== undefined || state.scoreMax !== undefined ? 1 : 0) +
    (state.dcMin !== undefined || state.dcMax !== undefined ? 1 : 0) +
    state.profitBands.length +
    state.ownerAgeBands.length +
    state.empBands.length +
    state.flags.length
  );
}

// ------------------------------------------------------- API row contract

/** Factor evidence trimmed for list payloads: raw `inputs` stripped. */
export type ScreenerFactor = FactorEvidence;

export interface ScreenerScore {
  status: ScoreStatus;
  statusReason: string | null;
  dealScore: number | null;
  dealScoreRaw: number | null;
  tier: Tier | null;
  aq: number | null;
  cp: number | null;
  so: number | null;
  dc: number | null;
  flags: ScoreFlag[];
  computedAt: string;
  /** Per-dimension score + confidence (drives hatched mini-bars, S2). */
  dims: { id: DimensionId; label: string; score: number | null; confidence: number | null }[];
  pillars: {
    id: string;
    label: string;
    dimension: DimensionId;
    score: number | null;
    effectiveWeight: number;
    confidence: number;
    factorIds: string[];
  }[];
  factors: ScreenerFactor[];
}

export interface ScreenerRowFin {
  year: number;
  currency: string;
  revenueEur: number | null;
  ebitdaEur: number | null;
  profitEur: number | null;
  profitBasis: string | null;
  margin: number | null;
  equityRatio: number | null;
}

export interface ScreenerRow {
  id: number;
  registryKey: string;
  name: string;
  country: string;
  city: string | null;
  region: string | null;
  industryCode: string | null;
  industryLabel: string | null;
  employeesCount: number | null;
  employeesMin: number | null;
  employeesMax: number | null;
  incorporated: string | null;
  website: string | null;
  lastSyncedAt: string;
  ownerAge: number | null;
  pipelineStage?: string;
  watched?: boolean;
  score?: ScreenerScore;
  fin?: ScreenerRowFin;
  estimate?: {
    revenueLowEur: number;
    revenueHighEur: number;
    netIncomeLowEur: number;
    netIncomeHighEur: number;
    basis: string;
  };
}

export interface FacetOption {
  value: string;
  count: number;
  label?: string;
  severity?: string;
}

export interface ScreenerFacets {
  country: FacetOption[];
  sector: FacetOption[];
  status: FacetOption[];
  tier: FacetOption[];
  profit: FacetOption[];
  age: FacetOption[];
  emp: FacetOption[];
  flag: FacetOption[];
}

export interface ScreenerResponse {
  total: number;
  offset: number;
  items: ScreenerRow[];
  facets?: ScreenerFacets;
}
