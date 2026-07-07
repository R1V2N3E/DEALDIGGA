import { describe, expect, it } from "vitest";
import {
  accountsFreshness,
  expectedAccountsYear,
  freshnessState,
  sourceKind,
  sourceLabel,
} from "@/lib/freshness";

/** SourceTag freshness logic (R-04, framework §6.2 volatility cadences). */

const NOW = new Date("2026-07-07T12:00:00Z");

function daysAgo(n: number): string {
  return new Date(NOW.getTime() - n * 24 * 3600 * 1000).toISOString();
}

describe("freshnessState by volatility class", () => {
  it("registry facts: fresh ≤90d, aging ≤36mo, stale beyond", () => {
    expect(freshnessState(daysAgo(0), "registry", NOW)).toBe("fresh");
    expect(freshnessState(daysAgo(89), "registry", NOW)).toBe("fresh");
    expect(freshnessState(daysAgo(91), "registry", NOW)).toBe("aging");
    expect(freshnessState(daysAgo(36 * 30 - 1), "registry", NOW)).toBe("aging");
    expect(freshnessState(daysAgo(36 * 30 + 1), "registry", NOW)).toBe("stale");
  });

  it("web facts: fresh ≤90d, aging ≤12mo, stale beyond", () => {
    expect(freshnessState(daysAgo(30), "web", NOW)).toBe("fresh");
    expect(freshnessState(daysAgo(180), "web", NOW)).toBe("aging");
    expect(freshnessState(daysAgo(400), "web", NOW)).toBe("stale");
  });

  it("hiring signals decay fastest (4-month half-life class)", () => {
    expect(freshnessState(daysAgo(20), "hiring", NOW)).toBe("fresh");
    expect(freshnessState(daysAgo(60), "hiring", NOW)).toBe("aging");
    expect(freshnessState(daysAgo(130), "hiring", NOW)).toBe("stale");
  });

  it("unknown future kinds use the middle web cadence, never crash", () => {
    expect(freshnessState(daysAgo(30), "epo-patents", NOW)).toBe("fresh");
    expect(freshnessState(daysAgo(200), "some-new-kind", NOW)).toBe("aging");
  });

  it("unparseable timestamps render stale, never fresh", () => {
    expect(freshnessState("not-a-date", "registry", NOW)).toBe("stale");
  });
});

describe("accounts freshness is filing-year based (§6.2 — DACH lag not punished)", () => {
  it("expects FY(now − 2) as the newest filing that must legally exist", () => {
    expect(expectedAccountsYear(NOW)).toBe(2024);
  });

  it("latest expected filing on file is fully fresh even if fetched long ago", () => {
    expect(accountsFreshness(2024, NOW)).toBe("fresh");
    expect(accountsFreshness(2025, NOW)).toBe("fresh");
  });

  it("one year behind is aging, more is stale, none is stale", () => {
    expect(accountsFreshness(2023, NOW)).toBe("aging");
    expect(accountsFreshness(2022, NOW)).toBe("stale");
    expect(accountsFreshness(undefined, NOW)).toBe("stale");
  });
});

describe("source id mapping", () => {
  it("maps known connectors to the registry class and webscan to web", () => {
    for (const s of ["brreg", "recherche-entreprises", "gleif", "cvrapi"]) {
      expect(sourceKind(s)).toBe("registry");
    }
    expect(sourceKind("websignal")).toBe("web");
    expect(sourceKind("derived")).toBe("derived");
  });

  it("unknown future source ids fall back generically (web cadence, id as label)", () => {
    expect(sourceKind("epo-ops")).toBe("web");
    expect(sourceLabel("epo-ops").short).toBe("epo-ops");
    expect(sourceLabel("epo-ops").long).toContain("epo-ops");
  });

  it("known sources get human-followable long names", () => {
    expect(sourceLabel("brreg").long).toContain("Norwegian");
    expect(sourceLabel("websignal").short).toBe("webscan");
  });
});
