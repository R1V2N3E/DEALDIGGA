import { beforeEach, describe, expect, it } from "vitest";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { DB } from "@/db";
import {
  STALE_LOCK_MS,
  acquireScanLease,
  computeNextRunAt,
  readLastCycle,
  releaseScanLease,
  runScanCycle,
  scanRunningSince,
  scanStatus,
} from "@/connectors/scheduler";
import { DEFAULT_SCAN_CONFIG, type ScanConfig } from "@/lib/scan-config";

/**
 * Scheduler guard (P1-07): the settings-KV lease must prevent overlapping
 * scan cycles across processes, reclaim stale leases from crashed runs, and
 * runScanCycle must refuse to start while the lease is held. The offline
 * cycle test disables every source, so nothing touches the network.
 */

function makeDb(): DB {
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle(sqlite, { schema }) as unknown as DB;
  migrate(db, { migrationsFolder: path.resolve(__dirname, "../drizzle") });
  return db;
}

const NO_SOURCES: ScanConfig = {
  ...DEFAULT_SCAN_CONFIG,
  sources: { brreg: false, "recherche-entreprises": false, gleif: false, cvrapi: false, "de-handelsregister": false },
};

let db: DB;
beforeEach(() => {
  db = makeDb();
});

describe("scan lease", () => {
  it("acquires when free, refuses while held, frees on release", () => {
    expect(acquireScanLease(db)).toBe(true);
    expect(acquireScanLease(db)).toBe(false);
    expect(scanRunningSince(db)).toBeTruthy();
    releaseScanLease(db);
    expect(scanRunningSince(db)).toBeUndefined();
    expect(acquireScanLease(db)).toBe(true);
  });

  it("reclaims a stale lease from a crashed run", () => {
    const crashedAt = Date.now() - STALE_LOCK_MS - 60_000;
    expect(acquireScanLease(db, crashedAt)).toBe(true);
    // Stale: not reported as running, and a new acquire wins.
    expect(scanRunningSince(db)).toBeUndefined();
    expect(acquireScanLease(db)).toBe(true);
  });
});

describe("runScanCycle", () => {
  function insertThesis() {
    db.insert(schema.theses)
      .values({
        name: "Guard test",
        countriesJson: '["NO"]',
        naceCodesJson: '["43.22"]',
        keywordsJson: "[]",
        weightsJson: '{"aq":0.4,"cp":0.3,"so":0.3}',
        active: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      })
      .run();
  }

  it("skips when another cycle holds the lease (overlap guard)", async () => {
    insertThesis();
    expect(acquireScanLease(db)).toBe(true);
    const outcome = await runScanCycle(db, { config: NO_SOURCES });
    expect(outcome).toEqual({ skipped: true, reason: "already-running" });
    // The refused run must not have stolen or released the original lease.
    expect(scanRunningSince(db)).toBeTruthy();
  });

  it("skips gracefully with no active thesis and releases the lease", async () => {
    const outcome = await runScanCycle(db, { config: NO_SOURCES });
    expect(outcome).toEqual({ skipped: true, reason: "no-active-thesis" });
    expect(scanRunningSince(db)).toBeUndefined();
  });

  it("runs a full offline cycle: summary + KV outcome + audit entry, lease released", async () => {
    insertThesis();
    const outcome = await runScanCycle(db, { config: NO_SOURCES, trigger: "cli" });
    expect("skipped" in outcome && outcome.skipped).toBeFalsy();
    const summary = outcome as Exclude<typeof outcome, { skipped: true; reason: string }>;
    expect(summary.ok).toBe(true);
    expect(summary.trigger).toBe("cli");
    expect(summary.theses).toHaveLength(1);
    expect(summary.totals.found).toBe(0); // all sources disabled — nothing fetched

    // Outcome persisted for Settings/dashboard.
    const last = readLastCycle(db);
    expect(last?.startedAt).toBe(summary.startedAt);
    expect(scanRunningSince(db)).toBeUndefined();

    // Audit-logged (§7.1) with counts only.
    const audit = db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "scan_cycle")).all();
    expect(audit).toHaveLength(1);
    expect(audit[0].subject).toBe("cli");
    const detail = JSON.parse(audit[0].detailJson ?? "{}") as { ok: boolean; theses: number[] };
    expect(detail.ok).toBe(true);
    expect(detail.theses).toHaveLength(1);
  });

  it("second cycle refuses while the first is mid-flight", async () => {
    insertThesis();
    // Simulate mid-flight: hold the lease as the "running" cycle would.
    expect(acquireScanLease(db)).toBe(true);
    const [a, b] = await Promise.all([
      runScanCycle(db, { config: NO_SOURCES }),
      runScanCycle(db, { config: NO_SOURCES }),
    ]);
    expect(a).toEqual({ skipped: true, reason: "already-running" });
    expect(b).toEqual({ skipped: true, reason: "already-running" });
  });
});

describe("computeNextRunAt", () => {
  const auto = { enabled: true, intervalHours: 24 };

  it("is undefined when auto-scan is off", () => {
    expect(computeNextRunAt("2026-07-07T00:00:00.000Z", { ...auto, enabled: false })).toBeUndefined();
  });

  it("is due immediately when no cycle ever ran", () => {
    const now = Date.parse("2026-07-07T10:00:00.000Z");
    expect(computeNextRunAt(undefined, auto, now)).toBe("2026-07-07T10:00:00.000Z");
  });

  it("is last start + interval", () => {
    expect(computeNextRunAt("2026-07-07T06:00:00.000Z", auto)).toBe("2026-07-08T06:00:00.000Z");
    expect(computeNextRunAt("2026-07-07T06:00:00.000Z", { enabled: true, intervalHours: 6 })).toBe(
      "2026-07-07T12:00:00.000Z",
    );
  });
});

describe("scanStatus", () => {
  it("reports defaults on a fresh database", () => {
    const s = scanStatus(db);
    expect(s.runningSince).toBeNull();
    expect(s.lastCycle).toBeNull();
    expect(s.autoScan).toEqual({ enabled: true, intervalHours: 24 });
    expect(s.nextRunAt).toBeTruthy(); // never ran → due now
  });
});
