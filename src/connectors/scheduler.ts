import { eq } from "drizzle-orm";
import type { DB } from "@/db";
import { getDb, nowIso, schema } from "@/db";
import { logAudit } from "@/db/audit";
import type { AutoScanConfig, ScanConfig } from "@/lib/scan-config";
import { loadAutoScan, loadScanConfig } from "@/db/scan-config";
import { processEnrichmentQueue, runScan, type ScanResult } from "./sync";

/**
 * Hands-off scan operations (P1-07): one "scan cycle" = scan every active
 * thesis (search + persist + connector depth + score) followed by an
 * enrichment-queue drain, guarded by a cross-process lease in the settings
 * KV so the in-app scheduler, the scan API and `npm run scan` can never
 * overlap. Each cycle is audit-logged (§7.1) and its outcome persisted for
 * the Settings page and dashboard.
 *
 * No new tables: lease, progress and last-outcome live in the settings KV
 * (`scan_cycle_lock`, `scan_cycle_progress`, `scan_last_cycle`).
 */

const LOCK_KEY = "scan_cycle_lock";
const PROGRESS_KEY = "scan_cycle_progress";
const LAST_CYCLE_KEY = "scan_last_cycle";
/** A lease older than this is considered abandoned (crashed process). */
export const STALE_LOCK_MS = 3 * 3600 * 1000;
const TICK_MS = 60_000;
/** First scheduler tick waits out server boot so manual actions win the lease. */
const BOOT_DELAY_MS = 60_000;

export interface ScanCycleThesisSummary {
  id: number;
  name: string;
  found: number;
  created: number;
  scored: number;
  newMatches: number;
  warnings: number;
}

export interface ScanCycleSummary {
  trigger: "scheduled" | "manual" | "cli";
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  ok: boolean;
  error?: string;
  theses: ScanCycleThesisSummary[];
  totals: {
    found: number;
    created: number;
    updated: number;
    enriched: number;
    queueBatches: number;
    queueProcessed: number;
    webscanned: number;
    connectorEnriched: number;
    patentsScanned: number;
    newlyRanked: number;
  };
}

export interface ScanCycleProgress {
  phase: string;
  startedAt: string;
  queueBatches: number;
  queueProcessed: number;
}

function kvGet(db: DB, key: string): string | undefined {
  return db.select().from(schema.settings).where(eq(schema.settings.key, key)).get()?.value;
}

function kvSet(db: DB, key: string, value: string): void {
  db.insert(schema.settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: schema.settings.key, set: { value } })
    .run();
}

function kvDelete(db: DB, key: string): void {
  db.delete(schema.settings).where(eq(schema.settings.key, key)).run();
}

/**
 * Try to take the cycle lease. Runs in a single synchronous transaction
 * (better-sqlite3 serializes writers), so two processes cannot both win.
 * A stale lease (crashed run) is reclaimed.
 */
export function acquireScanLease(db: DB, now = Date.now()): boolean {
  return db.transaction(() => {
    const held = kvGet(db, LOCK_KEY);
    if (held) {
      const heldAt = Date.parse(held);
      if (Number.isFinite(heldAt) && now - heldAt < STALE_LOCK_MS) return false;
    }
    kvSet(db, LOCK_KEY, new Date(now).toISOString());
    return true;
  });
}

export function releaseScanLease(db: DB): void {
  kvDelete(db, LOCK_KEY);
}

/** Non-stale lease timestamp, or undefined when no cycle is running. */
export function scanRunningSince(db: DB, now = Date.now()): string | undefined {
  const held = kvGet(db, LOCK_KEY);
  if (!held) return undefined;
  const heldAt = Date.parse(held);
  if (!Number.isFinite(heldAt) || now - heldAt >= STALE_LOCK_MS) return undefined;
  return held;
}

export function readLastCycle(db: DB): ScanCycleSummary | undefined {
  const raw = kvGet(db, LAST_CYCLE_KEY);
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as ScanCycleSummary;
  } catch {
    return undefined;
  }
}

export function readProgress(db: DB): ScanCycleProgress | undefined {
  const raw = kvGet(db, PROGRESS_KEY);
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as ScanCycleProgress;
  } catch {
    return undefined;
  }
}

/** Next scheduled run, ISO — undefined when auto-scan is off. Pure (testable). */
export function computeNextRunAt(
  lastStartedAt: string | undefined,
  auto: AutoScanConfig,
  now = Date.now(),
): string | undefined {
  if (!auto.enabled) return undefined;
  const last = lastStartedAt ? Date.parse(lastStartedAt) : NaN;
  if (!Number.isFinite(last)) return new Date(now).toISOString(); // never ran — due now
  return new Date(last + auto.intervalHours * 3600_000).toISOString();
}

export interface ScanCycleOptions {
  trigger?: ScanCycleSummary["trigger"];
  config?: ScanConfig;
}

export type ScanCycleOutcome =
  | { skipped: true; reason: "already-running" | "no-active-thesis" }
  | ({ skipped?: undefined } & ScanCycleSummary);

/**
 * Run one full scan cycle under the lease. Returns the summary, or a skip
 * marker when another cycle holds the lease / nothing is scannable.
 */
export async function runScanCycle(db: DB, opts: ScanCycleOptions = {}): Promise<ScanCycleOutcome> {
  const trigger = opts.trigger ?? "manual";
  if (!acquireScanLease(db)) return { skipped: true, reason: "already-running" };

  const startedAt = nowIso();
  const started = Date.now();
  const summary: ScanCycleSummary = {
    trigger,
    startedAt,
    finishedAt: startedAt,
    durationMs: 0,
    ok: false,
    theses: [],
    totals: {
      found: 0,
      created: 0,
      updated: 0,
      enriched: 0,
      queueBatches: 0,
      queueProcessed: 0,
      webscanned: 0,
      connectorEnriched: 0,
      patentsScanned: 0,
      newlyRanked: 0,
    },
  };
  const progress = (phase: string) =>
    kvSet(
      db,
      PROGRESS_KEY,
      JSON.stringify({
        phase,
        startedAt,
        queueBatches: summary.totals.queueBatches,
        queueProcessed: summary.totals.queueProcessed,
      } satisfies ScanCycleProgress),
    );

  try {
    const cfg = opts.config ?? loadScanConfig(db);
    const active = db.select().from(schema.theses).where(eq(schema.theses.active, true)).all();
    if (active.length === 0) {
      releaseScanLease(db);
      kvDelete(db, PROGRESS_KEY);
      return { skipped: true, reason: "no-active-thesis" };
    }

    for (const thesis of active) {
      progress(`scanning "${thesis.name}"`);
      console.log(`[scan-cycle] ${trigger}: scanning thesis ${thesis.id} "${thesis.name}"`);
      const res: ScanResult = await runScan(db, thesis.id, { config: cfg });
      let found = 0;
      let created = 0;
      let warnings = 0;
      for (const s of Object.values(res.stats)) {
        found += s.found;
        created += s.created;
        summary.totals.updated += s.updated;
        summary.totals.enriched += s.enriched;
        warnings += s.warnings.length;
      }
      summary.totals.found += found;
      summary.totals.created += created;
      summary.theses.push({
        id: thesis.id,
        name: thesis.name,
        found,
        created,
        scored: res.scored,
        newMatches: res.newMatches,
        warnings,
      });
    }

    // Drain the enrichment queue: keep pulling batches until nothing is due
    // or the per-cycle budget is spent. runScan already consumed one batch.
    summary.totals.queueBatches = summary.theses.length; // batches inside runScan
    for (let i = 0; i < cfg.queueDrainBatchesPerCycle; i++) {
      progress("draining enrichment queue");
      const r = await processEnrichmentQueue(db, { config: cfg });
      summary.totals.queueBatches++;
      summary.totals.queueProcessed += r.processed;
      summary.totals.webscanned += r.webscanned;
      summary.totals.connectorEnriched += r.connectorEnriched;
      summary.totals.patentsScanned += r.patentsScanned;
      summary.totals.newlyRanked += r.newlyRanked.length;
      console.log(
        `[scan-cycle] queue batch ${i + 1}: ${r.processed} processed, ${r.webscanned} webscanned, ${r.newlyRanked.length} newly ranked`,
      );
      if (r.processed === 0) break;
    }

    summary.ok = true;
  } catch (err) {
    summary.error = err instanceof Error ? err.message : String(err);
    console.error(`[scan-cycle] failed: ${summary.error}`);
  } finally {
    summary.finishedAt = nowIso();
    summary.durationMs = Date.now() - started;
    kvSet(db, LAST_CYCLE_KEY, JSON.stringify(summary));
    kvDelete(db, PROGRESS_KEY);
    releaseScanLease(db);
    // Audit (§7.1): counts and references only.
    logAudit(db, "scan_cycle", trigger, {
      ok: summary.ok,
      error: summary.error,
      theses: summary.theses.map((t) => t.id),
      found: summary.totals.found,
      created: summary.totals.created,
      queueProcessed: summary.totals.queueProcessed,
      newlyRanked: summary.totals.newlyRanked,
      durationMs: summary.durationMs,
    });
    console.log(
      `[scan-cycle] ${summary.ok ? "done" : "FAILED"} in ${Math.round(summary.durationMs / 1000)}s — found ${summary.totals.found}, created ${summary.totals.created}, queue ${summary.totals.queueProcessed}, newly ranked ${summary.totals.newlyRanked}`,
    );
  }
  return summary;
}

/** Consolidated status for the Settings page, dashboard and scan API. */
export function scanStatus(db: DB) {
  const auto = loadAutoScan(db);
  const lastCycle = readLastCycle(db);
  return {
    runningSince: scanRunningSince(db) ?? null,
    progress: readProgress(db) ?? null,
    lastCycle: lastCycle ?? null,
    autoScan: auto,
    nextRunAt: computeNextRunAt(lastCycle?.startedAt, auto) ?? null,
  };
}

const globalScheduler = globalThis as unknown as { __dsScanSchedulerStarted?: boolean };

/**
 * In-process scheduler: a one-minute tick that starts a scan cycle when
 * auto-scan is enabled and the interval has elapsed since the last cycle
 * START (so a 24h setting means one cycle per day regardless of runtime).
 * Reads the KV config every tick — settings changes apply without restart.
 * Started once per server process from src/instrumentation.ts.
 */
export function startScanScheduler(): void {
  if (globalScheduler.__dsScanSchedulerStarted) return;
  globalScheduler.__dsScanSchedulerStarted = true;
  const tick = () => {
    try {
      const db = getDb();
      const auto = loadAutoScan(db);
      if (!auto.enabled) return;
      if (scanRunningSince(db)) return;
      const nextAt = computeNextRunAt(readLastCycle(db)?.startedAt, auto);
      if (nextAt && Date.parse(nextAt) <= Date.now()) {
        void runScanCycle(db, { trigger: "scheduled" }).catch((err) => {
          console.error("[scan-scheduler] cycle crashed:", err);
        });
      }
    } catch (err) {
      console.error("[scan-scheduler] tick failed:", err);
    }
  };
  const boot = setTimeout(() => {
    tick();
    const timer = setInterval(tick, TICK_MS);
    timer.unref?.();
  }, BOOT_DELAY_MS);
  boot.unref?.();
  console.log("[scan-scheduler] started (tick 60s, boot delay 60s)");
}
