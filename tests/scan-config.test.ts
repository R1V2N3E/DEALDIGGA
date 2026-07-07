import { describe, expect, it } from "vitest";
import {
  AUTO_SCAN_MAX_HOURS,
  DEFAULT_AUTO_SCAN,
  DEFAULT_SCAN_CONFIG,
  SCAN_CONFIG_CEILINGS,
  isValidAutoScanInterval,
  isValidScanConfigValue,
  parseAutoScan,
  parseScanConfig,
} from "@/lib/scan-config";

/**
 * Scan-scope configuration (P1-07): the settings-KV boundary must be
 * tolerant of junk (falls back to defaults) but every cap must be clamped
 * to the hard ceilings — the ceilings are what keep a hand-edited settings
 * row from turning a scan impolite.
 */

describe("parseScanConfig", () => {
  it("returns the production defaults for missing/empty/junk input", () => {
    expect(parseScanConfig(undefined)).toEqual(DEFAULT_SCAN_CONFIG);
    expect(parseScanConfig(null)).toEqual(DEFAULT_SCAN_CONFIG);
    expect(parseScanConfig("")).toEqual(DEFAULT_SCAN_CONFIG);
    expect(parseScanConfig("not json {")).toEqual(DEFAULT_SCAN_CONFIG);
    expect(parseScanConfig("[1,2,3]")).toEqual(DEFAULT_SCAN_CONFIG);
  });

  it("keeps valid overrides", () => {
    const cfg = parseScanConfig(
      JSON.stringify({
        sources: { brreg: false, cvrapi: false },
        searchLimitPerConnector: 600,
        queueBatchPerScan: 48,
      }),
    );
    expect(cfg.sources.brreg).toBe(false);
    expect(cfg.sources.cvrapi).toBe(false);
    expect(cfg.sources.gleif).toBe(true); // untouched → default
    expect(cfg.searchLimitPerConnector).toBe(600);
    expect(cfg.queueBatchPerScan).toBe(48);
    expect(cfg.enrichCapPerConnector).toBe(DEFAULT_SCAN_CONFIG.enrichCapPerConnector);
  });

  it("clamps every cap to its hard ceiling and to a floor of 1", () => {
    const cfg = parseScanConfig(
      JSON.stringify({
        searchLimitPerConnector: 999999,
        enrichCapPerConnector: -5,
        webProbeCap: 0,
        queueBatchPerScan: 10000,
        queueDrainBatchesPerCycle: 1e9,
      }),
    );
    expect(cfg.searchLimitPerConnector).toBe(SCAN_CONFIG_CEILINGS.searchLimitPerConnector);
    expect(cfg.enrichCapPerConnector).toBe(1);
    expect(cfg.webProbeCap).toBe(1);
    expect(cfg.queueBatchPerScan).toBe(SCAN_CONFIG_CEILINGS.queueBatchPerScan);
    expect(cfg.queueDrainBatchesPerCycle).toBe(SCAN_CONFIG_CEILINGS.queueDrainBatchesPerCycle);
  });

  it("tolerates junk field types (numeric strings accepted, junk → default)", () => {
    const cfg = parseScanConfig(
      JSON.stringify({
        sources: { brreg: "yes" }, // non-boolean → default
        searchLimitPerConnector: "250",
        enrichCapPerConnector: "lots",
      }),
    );
    expect(cfg.sources.brreg).toBe(true);
    expect(cfg.searchLimitPerConnector).toBe(250);
    expect(cfg.enrichCapPerConnector).toBe(DEFAULT_SCAN_CONFIG.enrichCapPerConnector);
  });

  it("defaults are within the ceilings (sanity)", () => {
    for (const key of Object.keys(SCAN_CONFIG_CEILINGS) as (keyof typeof SCAN_CONFIG_CEILINGS)[]) {
      expect(DEFAULT_SCAN_CONFIG[key]).toBeLessThanOrEqual(SCAN_CONFIG_CEILINGS[key]);
      expect(DEFAULT_SCAN_CONFIG[key]).toBeGreaterThanOrEqual(1);
    }
  });
});

describe("parseAutoScan", () => {
  it("defaults: enabled, 24h", () => {
    expect(parseAutoScan(undefined, undefined)).toEqual(DEFAULT_AUTO_SCAN);
    expect(DEFAULT_AUTO_SCAN).toEqual({ enabled: true, intervalHours: 24 });
  });

  it("parses the two KV strings", () => {
    expect(parseAutoScan("false", "12")).toEqual({ enabled: false, intervalHours: 12 });
    expect(parseAutoScan("true", "168")).toEqual({ enabled: true, intervalHours: 168 });
  });

  it("clamps the interval and tolerates junk", () => {
    expect(parseAutoScan("junk", "0").enabled).toBe(true);
    expect(parseAutoScan("true", "0").intervalHours).toBe(1);
    expect(parseAutoScan("true", "9999").intervalHours).toBe(AUTO_SCAN_MAX_HOURS);
    expect(parseAutoScan("true", "not-a-number").intervalHours).toBe(24);
  });
});

describe("settings-boundary validators", () => {
  it("scan_config accepts only JSON objects", () => {
    expect(isValidScanConfigValue('{"searchLimitPerConnector":100}')).toBe(true);
    expect(isValidScanConfigValue("{}")).toBe(true);
    expect(isValidScanConfigValue("[1]")).toBe(false);
    expect(isValidScanConfigValue("junk")).toBe(false);
    expect(isValidScanConfigValue("null")).toBe(false);
  });

  it("auto_scan_interval_hours accepts integers 1–168 only", () => {
    expect(isValidAutoScanInterval("24")).toBe(true);
    expect(isValidAutoScanInterval("1")).toBe(true);
    expect(isValidAutoScanInterval("168")).toBe(true);
    expect(isValidAutoScanInterval("0")).toBe(false);
    expect(isValidAutoScanInterval("169")).toBe(false);
    expect(isValidAutoScanInterval("12.5")).toBe(false);
    expect(isValidAutoScanInterval("abc")).toBe(false);
  });
});
