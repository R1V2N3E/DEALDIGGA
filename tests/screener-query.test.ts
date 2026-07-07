import { beforeAll, describe, expect, it } from "vitest";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import * as schema from "@/db/schema";
import type { DB } from "@/db";
import { getWatchlist, screenCompanies, setWatchlist } from "@/db/screener";
import { DEFAULT_STATE, type ScreenerState } from "@/lib/screener-params";
import type { DealScoreResult, FactorEvidence, PillarId, Provenance } from "@/lib/types";

/**
 * SQL-side screener contract (ux charter §3 S5/S9): filtering, sorting and
 * facet counting execute in SQL over an in-memory database built from the
 * real migrations. Synthetic fixtures, test-only — never product data.
 */

const NOW = new Date("2026-07-07T00:00:00Z");
const prov: Provenance = { source: "brreg", ref: "test://fixture", fetchedAt: "2026-06-20T00:00:00Z" };

function resultJson(partial: {
  status: DealScoreResult["status"];
  dealScore?: number;
  tier?: DealScoreResult["tier"];
  dc: number;
  factors: DealScoreResult["factors"];
  flags?: DealScoreResult["flags"];
  storyScore?: number;
}): string {
  const result: DealScoreResult = {
    status: partial.status,
    dealScore: partial.dealScore,
    dealScoreRaw: partial.dealScore,
    tier: partial.tier,
    dataConfidence: partial.dc,
    dimensions: [
      {
        id: "aq", label: "AcquisitionQuality", weight: 0.4, score: 65, confidence: 0.6,
        coverage: 0.7, lowCoverage: false,
        pillars: [{ id: "aq.fin", label: "Financial quality", weight: 0.45, effectiveWeight: 0.5, score: 70, confidence: 0.8, coverage: 0.8, factorIds: ["aq.fin.profit_trend"] }],
      },
      {
        id: "cp", label: "CloseProbability", weight: 0.3, score: 80, confidence: 0.6,
        coverage: 0.6, lowCoverage: false,
        pillars: [{ id: "cp", label: "Close probability", weight: 1, effectiveWeight: 1, score: 80, confidence: 0.6, coverage: 0.6, factorIds: ["cp.owner_age"] }],
      },
      {
        id: "so", label: "StandOutQuality", weight: 0.3, score: 55, confidence: 0.4,
        coverage: 0.5, lowCoverage: false,
        pillars: [{ id: "so.story", label: "Equity story", weight: 0.4, effectiveWeight: 1, score: partial.storyScore ?? 58, confidence: 0.45, coverage: 0.6, factorIds: [] }],
      },
    ],
    factors: partial.factors,
    flags: partial.flags ?? [],
    frameworkVersion: "test",
    asOf: "2026-07-01",
  };
  return JSON.stringify(result);
}

function factor(signalId: string, value: number | string, score: number): FactorEvidence {
  return {
    signalId,
    dimension: signalId.startsWith("cp") ? "cp" : signalId.startsWith("so") ? "so" : "aq",
    pillar: (signalId.startsWith("cp") ? "cp" : signalId.split(".").slice(0, 2).join(".")) as PillarId,
    label: signalId,
    inputs: { secret: "should-be-stripped" },
    value,
    score,
    weight: 0.2,
    effectiveWeight: 0.3,
    contribution: score * 0.3,
    confidence: 0.7,
    reason: `${signalId} synthetic`,
    provenance: [prov],
    flags: [],
  };
}

let db: DB;

beforeAll(() => {
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: path.join(__dirname, "..", "drizzle") });

  db.insert(schema.theses).values({
    id: 1, name: "Test thesis", weightsJson: JSON.stringify({ aq: 0.4, cp: 0.3, so: 0.3 }),
    createdAt: "2026-07-01T00:00:00Z", updatedAt: "2026-07-01T00:00:00Z",
  }).run();
  db.insert(schema.theses).values({
    id: 2, name: "Second thesis", weightsJson: JSON.stringify({ aq: 0.4, cp: 0.3, so: 0.3 }),
    createdAt: "2026-07-01T00:00:00Z", updatedAt: "2026-07-01T00:00:00Z",
  }).run();

  const base = { firstSeenAt: "2026-06-01T00:00:00Z", lastSyncedAt: "2026-07-01T00:00:00Z" };
  db.insert(schema.companies).values([
    { id: 1, registryKey: "NO:1", country: "NO", name: "Fixture Rør AS", city: "Oslo", industryCode: "43.221", industryLabel: "Plumbing", employeesCount: 45, incorporated: "1998-04-01", ...base },
    { id: 2, registryKey: "FR:2", country: "FR", name: "Fixture Logiciels SARL", city: "Lyon", industryCode: "62.01", industryLabel: "Software", employeesCount: 12, incorporated: "2015-02-01", ...base },
    { id: 3, registryKey: "DE:3", country: "DE", name: "Fixture Metall GmbH", city: "Essen", industryCode: "25.62", industryLabel: "Machining", employeesCount: 20, incorporated: "1990-01-01", ...base },
    { id: 4, registryKey: "NO:4", country: "NO", name: "Fixture Legacy AS", city: "Bergen", industryCode: "46.10", industryLabel: "Wholesale", ...base },
  ]).run();

  db.insert(schema.officers).values([
    { companyId: 1, name: "Ola Nordmann", role: "Daglig leder", roleCode: "DAGL", birthYear: 1962, active: true, source: "brreg", ref: "test://o1", fetchedAt: prov.fetchedAt },
    { companyId: 2, name: "Jeanne Martin", role: "Président", birthYear: 1985, active: true, source: "recherche-entreprises", ref: "test://o2", fetchedAt: prov.fetchedAt },
  ]).run();

  db.insert(schema.financials).values([
    { companyId: 1, year: 2024, currency: "NOK", revenue: 95_000_000, netIncome: 9_000_000, source: "brreg", ref: "test://f1", fetchedAt: prov.fetchedAt },
    { companyId: 2, year: 2024, currency: "EUR", revenue: 1_200_000, netIncome: 150_000, equity: 300_000, totalAssets: 600_000, source: "recherche-entreprises", ref: "test://f2", fetchedAt: prov.fetchedAt },
  ]).run();

  const warn = { id: "warn.test", severity: "warn" as const, label: "Test warning", detail: "synthetic" };
  db.insert(schema.scores).values([
    {
      companyId: 1, thesisId: 1, status: "ranked", statusReason: null,
      dealScore: 71, dealScoreRaw: 66, tier: "B", aq: 65, cp: 80, so: 55, dc: 0.55,
      flagsJson: JSON.stringify([warn]),
      resultJson: resultJson({
        status: "ranked", dealScore: 71, tier: "B", dc: 0.55,
        factors: [factor("cp.owner_age", 64, 100), factor("aq.fin.profit_trend", "+6.0%/y", 80)],
        flags: [warn],
      }),
      computedAt: "2026-07-01T00:00:00Z",
    },
    {
      companyId: 2, thesisId: 1, status: "enrich",
      statusReason: "DataConfidence 0.28 is below the 0.35 ranking floor (D1) — routed to enrichment",
      dealScore: 52, dealScoreRaw: 60, tier: "C", aq: 55, cp: 40, so: 50, dc: 0.28,
      flagsJson: "[]",
      resultJson: resultJson({ status: "enrich", dealScore: 52, tier: "C", dc: 0.28, factors: [factor("cp.owner_age", 41, 10)], storyScore: 30 }),
      computedAt: "2026-07-01T00:00:00Z",
    },
    // Legacy-model row: no status → renders/filters as unscored.
    { companyId: 4, thesisId: 1, fit: 0.5, sellability: 0.5, confidence: 0.5, composite: 0.5, signalsJson: "[]", computedAt: "2026-05-01T00:00:00Z" },
    // Thesis-2 score for company 3 (thesis picking).
    { companyId: 3, thesisId: 2, status: "screened_out", statusReason: "Region outside thesis", dc: 0.4, flagsJson: "[]", computedAt: "2026-07-01T00:00:00Z" },
  ]).run();
});

function screen(patch: Partial<ScreenerState>, opts: { limit?: number; offset?: number; facets?: boolean } = {}) {
  return screenCompanies(db, {
    state: { ...DEFAULT_STATE, ...patch },
    limit: opts.limit ?? 50,
    offset: opts.offset ?? 0,
    withFacets: opts.facets,
    now: NOW,
  });
}

describe("screenCompanies — SQL filtering and sorting (S9)", () => {
  it("ranks by DealScore desc with missing scores last (S4 default)", () => {
    const { total, items } = screen({});
    expect(total).toBe(4);
    expect(items.map((i) => i.id)).toEqual([1, 2, 4, 3]); // 71, 52, then unscored by name
  });

  it("converts financials to EUR in SQL with the lib/fx rates", () => {
    const { items } = screen({ countries: ["NO"] });
    const a = items.find((i) => i.id === 1);
    expect(a?.fin?.revenueEur).toBeCloseTo(95_000_000 * 0.085, 0);
    expect(a?.fin?.profitEur).toBeCloseTo(9_000_000 * 0.085, 0);
    expect(a?.fin?.profitBasis).toBe("net income 2024");
  });

  it("filters by country, status (incl. unscored + legacy rows), tier and DC", () => {
    expect(screen({ countries: ["NO"] }).total).toBe(2);
    // Company 4 has only a legacy-model row (status NULL) → unscored.
    expect(screen({ statuses: ["unscored"] }).items.map((i) => i.id)).toEqual([4]);
    // Company 3's only score lives under thesis 2 → picked in no-thesis mode.
    expect(screen({ statuses: ["screened_out"] }).items.map((i) => i.id)).toEqual([3]);
    expect(screen({ statuses: ["ranked", "enrich"] }).total).toBe(2);
    expect(screen({ tiers: ["C"] }).items.map((i) => i.id)).toEqual([2]);
    expect(screen({ dcMax: 0.3 }).items.map((i) => i.id)).toEqual([2]);
    expect(screen({ scoreMin: 60 }).items.map((i) => i.id)).toEqual([1]);
  });

  it("filters by profit band on the EUR-approximated latest year", () => {
    expect(screen({ profitBands: ["500k-1m"] }).items.map((i) => i.id)).toEqual([1]); // 765k EUR
    expect(screen({ profitBands: ["0-250k"] }).items.map((i) => i.id)).toEqual([2]);
    expect(screen({ profitBands: ["unknown"] }).items.map((i) => i.id).sort()).toEqual([3, 4]);
  });

  it("filters by owner-age band from officers' birth years", () => {
    expect(screen({ ownerAgeBands: ["60-64"] }).items.map((i) => i.id)).toEqual([1]); // 1962 → ~64
    expect(screen({ ownerAgeBands: ["lt50"] }).items.map((i) => i.id)).toEqual([2]); // 1985 → ~41
    expect(screen({ ownerAgeBands: ["unknown"] }).total).toBe(2);
  });

  it("filters by employee band and flag presence (json)", () => {
    expect(screen({ empBands: ["10-24"] }).items.map((i) => i.id).sort()).toEqual([2, 3]);
    expect(screen({ flags: ["warn.test"] }).items.map((i) => i.id)).toEqual([1]);
  });

  it("searches name and registry key with LIKE escaping", () => {
    expect(screen({ q: "rør" }).items.map((i) => i.id)).toEqual([1]);
    expect(screen({ q: "FR:2" }).items.map((i) => i.id)).toEqual([2]);
    expect(screen({ q: "100%" }).total).toBe(0);
  });

  it("sorts by officer age and by stored factor evidence scores", () => {
    expect(screen({ sort: "ownerAge", dir: "asc" }).items.map((i) => i.id)).toEqual([2, 1, 4, 3]);
    expect(screen({ sort: "trend", dir: "desc" }).items[0].id).toBe(1);
    expect(screen({ sort: "story", dir: "desc" }).items[0].id).toBe(1);
  });

  it("pages with limit/offset in SQL", () => {
    const p0 = screen({}, { limit: 2, offset: 0 });
    const p1 = screen({}, { limit: 2, offset: 2 });
    expect(p0.items.map((i) => i.id)).toEqual([1, 2]);
    expect(p1.items.map((i) => i.id)).toEqual([4, 3]);
    expect(p0.total).toBe(4);
  });

  it("scopes scores to the selected thesis", () => {
    const t2 = screen({ thesis: 2 });
    const c3 = t2.items.find((i) => i.id === 3);
    expect(c3?.score?.status).toBe("screened_out");
    expect(t2.items.find((i) => i.id === 1)?.score).toBeUndefined();
    const t1 = screen({ thesis: 1 });
    expect(t1.items.find((i) => i.id === 3)?.score).toBeUndefined();
  });

  it("strips raw factor inputs from list payloads but keeps evidence", () => {
    const a = screen({ countries: ["NO"] }).items.find((i) => i.id === 1);
    const f = a?.score?.factors.find((x) => x.signalId === "cp.owner_age");
    expect(f).toBeDefined();
    expect(f?.inputs).toEqual({});
    expect(f?.reason).toContain("cp.owner_age");
    expect(f?.provenance[0]?.source).toBe("brreg");
    expect(a?.score?.pillars.some((p) => p.id === "so.story")).toBe(true);
  });

  it("estimates financials only where no filed accounts exist", () => {
    const rows = screen({}).items;
    expect(rows.find((i) => i.id === 1)?.estimate).toBeUndefined();
    expect(rows.find((i) => i.id === 3)?.estimate).toBeDefined();
  });
});

describe("screenCompanies — live facet counts (S5)", () => {
  it("computes each facet against the other active facets", () => {
    const { facets } = screen({ countries: ["NO"] }, { facets: true });
    // Country facet ignores its own selection…
    expect(facets?.country.find((o) => o.value === "NO")?.count).toBe(2);
    expect(facets?.country.find((o) => o.value === "FR")?.count).toBe(1);
    expect(facets?.country.find((o) => o.value === "DE")?.count).toBe(1);
    // …while other facets respect the country filter.
    expect(facets?.status.find((o) => o.value === "ranked")?.count).toBe(1);
    expect(facets?.status.find((o) => o.value === "unscored")?.count).toBe(1);
    expect(facets?.status.find((o) => o.value === "enrich")).toBeUndefined();
  });

  it("labels sector facets with NACE divisions and lists flags with severity", () => {
    const { facets } = screen({}, { facets: true });
    // No thesis selected → the healthiest row per company is picked, so
    // company 3's thesis-2 screened_out row shows up in the status facet.
    expect(facets?.status.map((o) => [o.value, o.count]).sort()).toEqual([
      ["enrich", 1],
      ["ranked", 1],
      ["screened_out", 1],
      ["unscored", 1],
    ]);
    const sector43 = facets?.sector.find((o) => o.value === "43");
    expect(sector43?.count).toBe(1);
    expect(sector43?.label).toMatch(/construction/i);
    const flag = facets?.flag.find((o) => o.value === "warn.test");
    expect(flag?.count).toBe(1);
    expect(flag?.severity).toBe("warn");
    expect(flag?.label).toBe("Test warning");
  });
});

describe("watchlist storage (settings KV)", () => {
  it("round-trips ids and surfaces watched flags on rows", () => {
    expect(getWatchlist(db)).toEqual([]);
    setWatchlist(db, [3, 1, 1]);
    expect(getWatchlist(db)).toEqual([1, 3]);
    const rows = screen({}).items;
    expect(rows.find((r) => r.id === 1)?.watched).toBe(true);
    expect(rows.find((r) => r.id === 2)?.watched).toBeUndefined();
    setWatchlist(db, []);
    expect(getWatchlist(db)).toEqual([]);
  });
});
