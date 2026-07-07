/**
 * Scan-scope configuration (P1-07), persisted in the settings KV:
 *  - `scan_config`      JSON: enabled sources + per-scan caps
 *  - `auto_scan_enabled`         "true" | "false" (default true)
 *  - `auto_scan_interval_hours`  integer hours between auto-scans (default 24)
 *
 * Parsing is tolerant (junk falls back to defaults) but every cap is clamped
 * to a hard ceiling. The ceilings size per-scan VOLUME only — the actual
 * request politeness (per-host throttle, robots, TTL caches, SSRF guard)
 * lives in src/connectors/http.ts and is not configurable here, so even the
 * ceiling values stay well inside the documented per-host allowances
 * (security charter §5.5; per-source notes in connectors/http.ts).
 *
 * PURE module (client-safe): the settings-KV loaders live in
 * src/db/scan-config.ts so client components can import the types,
 * defaults and parsers without dragging in better-sqlite3.
 */

/** Sources a scan may search; ids match src/connectors CONNECTORS. */
export const SCAN_SOURCE_IDS = ["brreg", "recherche-entreprises", "gleif", "cvrapi", "de-handelsregister"] as const;
export type ScanSourceId = (typeof SCAN_SOURCE_IDS)[number];

export interface ScanConfig {
  /** Connector on/off per source id (region scope rides on the source). */
  sources: Record<ScanSourceId, boolean>;
  /** Target companies per connector per scan (paged fetches inside the connector). */
  searchLimitPerConnector: number;
  /** Companies given connector depth (officers/financials/ownership) per connector per scan. */
  enrichCapPerConnector: number;
  /** Legacy homepage freshness probes per scan. */
  webProbeCap: number;
  /** Enrichment-queue companies processed per batch. */
  queueBatchPerScan: number;
  /** Max queue batches per scheduled cycle (bounds a hands-off run). */
  queueDrainBatchesPerCycle: number;
}

export interface AutoScanConfig {
  enabled: boolean;
  intervalHours: number;
}

/**
 * Production defaults. Sized so a full scan stays a background-length run:
 * search is a handful of paged requests per source; depth enrichment is
 * 1–2 requests per company at the per-host throttle; the queue batch is
 * dominated by webscans (≤7 fetches each, all to the company's own host).
 */
export const DEFAULT_SCAN_CONFIG: ScanConfig = {
  sources: { brreg: true, "recherche-entreprises": true, gleif: true, cvrapi: true, "de-handelsregister": true },
  searchLimitPerConnector: 400,
  enrichCapPerConnector: 60,
  webProbeCap: 20,
  queueBatchPerScan: 32,
  queueDrainBatchesPerCycle: 25,
};

/**
 * Hard ceilings (not user-raisable): keep any single scan bounded even with
 * a hand-edited settings row. brreg/FR/GLEIF page sizes are documented
 * (10k result window / per_page 25 / page[size] 200); cvrapi is a fair-use
 * lookup service and is additionally hard-capped inside the connector.
 */
export const SCAN_CONFIG_CEILINGS: Omit<ScanConfig, "sources"> = {
  searchLimitPerConnector: 2000,
  enrichCapPerConnector: 200,
  webProbeCap: 50,
  queueBatchPerScan: 100,
  queueDrainBatchesPerCycle: 60,
};

export const DEFAULT_AUTO_SCAN: AutoScanConfig = { enabled: true, intervalHours: 24 };
/** Interval bounds: hourly at most, weekly at least. */
export const AUTO_SCAN_MIN_HOURS = 1;
export const AUTO_SCAN_MAX_HOURS = 168;

function clampCap(raw: unknown, fallback: number, ceiling: number): number {
  const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(ceiling, Math.max(1, Math.round(n)));
}

/** Parse the `scan_config` KV value. Tolerant: junk → defaults, caps clamped. */
export function parseScanConfig(raw: string | undefined | null): ScanConfig {
  let parsed: unknown;
  try {
    parsed = raw ? JSON.parse(raw) : undefined;
  } catch {
    parsed = undefined;
  }
  const obj = (parsed && typeof parsed === "object" ? parsed : {}) as Record<string, unknown>;
  const rawSources = (obj.sources && typeof obj.sources === "object" ? obj.sources : {}) as Record<
    string,
    unknown
  >;
  const sources = Object.fromEntries(
    SCAN_SOURCE_IDS.map((id) => [
      id,
      typeof rawSources[id] === "boolean" ? (rawSources[id] as boolean) : DEFAULT_SCAN_CONFIG.sources[id],
    ]),
  ) as Record<ScanSourceId, boolean>;
  return {
    sources,
    searchLimitPerConnector: clampCap(
      obj.searchLimitPerConnector,
      DEFAULT_SCAN_CONFIG.searchLimitPerConnector,
      SCAN_CONFIG_CEILINGS.searchLimitPerConnector,
    ),
    enrichCapPerConnector: clampCap(
      obj.enrichCapPerConnector,
      DEFAULT_SCAN_CONFIG.enrichCapPerConnector,
      SCAN_CONFIG_CEILINGS.enrichCapPerConnector,
    ),
    webProbeCap: clampCap(obj.webProbeCap, DEFAULT_SCAN_CONFIG.webProbeCap, SCAN_CONFIG_CEILINGS.webProbeCap),
    queueBatchPerScan: clampCap(
      obj.queueBatchPerScan,
      DEFAULT_SCAN_CONFIG.queueBatchPerScan,
      SCAN_CONFIG_CEILINGS.queueBatchPerScan,
    ),
    queueDrainBatchesPerCycle: clampCap(
      obj.queueDrainBatchesPerCycle,
      DEFAULT_SCAN_CONFIG.queueDrainBatchesPerCycle,
      SCAN_CONFIG_CEILINGS.queueDrainBatchesPerCycle,
    ),
  };
}

/** Parse the two auto-scan KV values. Junk → defaults; hours clamped to bounds. */
export function parseAutoScan(
  enabledRaw: string | undefined | null,
  intervalRaw: string | undefined | null,
): AutoScanConfig {
  const enabled =
    enabledRaw === "true" ? true : enabledRaw === "false" ? false : DEFAULT_AUTO_SCAN.enabled;
  const n = intervalRaw && intervalRaw.trim() !== "" ? Number(intervalRaw) : NaN;
  const intervalHours = Number.isFinite(n)
    ? Math.min(AUTO_SCAN_MAX_HOURS, Math.max(AUTO_SCAN_MIN_HOURS, Math.round(n)))
    : DEFAULT_AUTO_SCAN.intervalHours;
  return { enabled, intervalHours };
}

/** True when the value is acceptable for the settings-KV boundary (§4.1.3). */
export function isValidScanConfigValue(raw: string): boolean {
  try {
    const parsed = JSON.parse(raw);
    return Boolean(parsed) && typeof parsed === "object" && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

export function isValidAutoScanInterval(raw: string): boolean {
  const n = Number(raw);
  return Number.isInteger(n) && n >= AUTO_SCAN_MIN_HOURS && n <= AUTO_SCAN_MAX_HOURS;
}
