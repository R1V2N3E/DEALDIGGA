import { eq } from "drizzle-orm";
import type { DB } from "@/db";
import { schema } from "@/db";
import {
  parseAutoScan,
  parseScanConfig,
  type AutoScanConfig,
  type ScanConfig,
} from "@/lib/scan-config";

/** Settings-KV loaders for the scan config (server-side companion to src/lib/scan-config.ts). */

function kv(db: DB, key: string): string | undefined {
  const row = db.select().from(schema.settings).where(eq(schema.settings.key, key)).get();
  return row?.value;
}

export function loadScanConfig(db: DB): ScanConfig {
  return parseScanConfig(kv(db, "scan_config"));
}

export function loadAutoScan(db: DB): AutoScanConfig {
  return parseAutoScan(kv(db, "auto_scan_enabled"), kv(db, "auto_scan_interval_hours"));
}
