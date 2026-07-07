import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { DB } from "@/db";
import {
  chooseOpenRegisterMatch,
  indicatorsToYears,
  openRegisterEnabled,
  openRegisterLookupDue,
  openRegisterStep,
} from "@/connectors/openregister";
import { persistCompany } from "@/connectors/persist";
import type { NormalizedCompany, Provenance } from "@/lib/types";

/**
 * P3-02c OpenRegister financials enrichment: refusal-first entity matching,
 * indicator normalization (cents → EUR, consolidated skipped), lookup-due
 * bookkeeping, and the persist path. SYNTHETIC fixtures only — the API
 * responses below mirror docs.openregister.de shapes with invented data;
 * tests never call the live API (fetch is stubbed).
 */

const DAY_MS = 24 * 3600 * 1000;

function makeDb(): DB {
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle(sqlite, { schema }) as unknown as DB;
  migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  return db;
}

const REG_PROV: Provenance = {
  source: "de-handelsregister",
  ref: "HRB 440524, Amtsgericht Stuttgart — SI, www.handelsregister.de",
  fetchedAt: "2026-07-01T00:00:00.000Z",
};

const germanCompany: NormalizedCompany = {
  registryKey: "DE:B2609:HRB440524",
  country: "DE",
  name: { value: "REX SANITÄR-HEIZUNG GMBH", prov: REG_PROV },
  status: { value: "active", prov: REG_PROV },
};

const HIT = {
  company_id: "DE-HRB-B2609-440524",
  name: "REX Sanitär-Heizung GmbH",
  register_number: "440524",
  register_type: "HRB",
  register_court: "Stuttgart",
  active: true,
};

// ------------------------------------------------------------ matching

describe("chooseOpenRegisterMatch (refusal-first)", () => {
  const subject = { registryKey: "DE:B2609:HRB440524", name: "REX SANITÄR-HEIZUNG GMBH" };

  it("matches on register number + type + exact normalized name + court agreement", () => {
    const res = chooseOpenRegisterMatch(subject, [HIT]);
    expect(res).toEqual({ companyId: "DE-HRB-B2609-440524" });
  });

  it("refuses when no hit agrees on the register number", () => {
    const res = chooseOpenRegisterMatch(subject, [{ ...HIT, register_number: "999999" }]);
    expect(res).toHaveProperty("refused");
  });

  it("refuses when the name disagrees despite a number match", () => {
    const res = chooseOpenRegisterMatch(subject, [{ ...HIT, name: "Völlig Andere Firma GmbH" }]);
    expect(res).toHaveProperty("refused");
  });

  it("refuses when the register type disagrees", () => {
    const res = chooseOpenRegisterMatch(subject, [{ ...HIT, register_type: "HRA" }]);
    expect(res).toHaveProperty("refused");
  });

  it("refuses when the court clearly disagrees", () => {
    const res = chooseOpenRegisterMatch(subject, [{ ...HIT, register_court: "München" }]);
    expect(res).toHaveProperty("refused");
  });

  it("refuses ambiguity across distinct register entries", () => {
    // Unknown court code on our side (court guard cannot resolve).
    const res = chooseOpenRegisterMatch(
      { registryKey: "DE:Z9999:HRB1", name: "Muster Spezialbau GmbH" },
      [
        { ...HIT, company_id: "DE-HRB-A-1", name: "Muster Spezialbau GmbH", register_number: "1", register_court: "Aachen" },
        { ...HIT, company_id: "DE-HRB-B-1", name: "Muster Spezialbau GmbH", register_number: "1", register_court: "Bonn" },
      ],
    );
    expect(res).toHaveProperty("refused");
  });

  it("refuses names too generic for safe matching", () => {
    const res = chooseOpenRegisterMatch(
      { registryKey: "DE:B2609:HRB1", name: "Bau GmbH" },
      [{ ...HIT, name: "Bau GmbH", register_number: "1" }],
    );
    expect(res).toHaveProperty("refused");
  });

  it("refuses non-German registry keys outright", () => {
    const res = chooseOpenRegisterMatch({ registryKey: "NO:911577240", name: "Golden Rør AS" }, [HIT]);
    expect(res).toHaveProperty("refused");
  });
});

// ------------------------------------------------------------ indicators

const FIN_RESPONSE = {
  reports: [
    { report_id: "aaaa1111-0000-0000-0000-000000000000", consolidated: false, report_end_date: "2023-12-31" },
    { report_id: "bbbb2222-0000-0000-0000-000000000000", consolidated: false, report_end_date: "2022-12-31" },
    { report_id: "cccc3333-0000-0000-0000-000000000000", consolidated: true, report_end_date: "2023-12-31" },
  ],
  indicators: [
    {
      date: "2023-12-31",
      report_id: "aaaa1111-0000-0000-0000-000000000000",
      balance_sheet_total: 512_345_67,
      net_income: 123_456_78,
      ebit: null,
      ebitda: null,
      revenue: 2_500_000_00,
      equity: 300_000_00,
      financial_debt: 80_000_00,
      bank_debt: 50_000_00,
    },
    {
      date: "2022-12-31",
      report_id: "bbbb2222-0000-0000-0000-000000000000",
      balance_sheet_total: null,
      net_income: 90_000_00,
      ebit: 110_000_00,
      ebitda: null,
      revenue: null,
      equity: 250_000_00,
      financial_debt: null,
      bank_debt: 60_000_00,
    },
    {
      // Consolidated group report — must be skipped entirely.
      date: "2023-12-31",
      report_id: "cccc3333-0000-0000-0000-000000000000",
      balance_sheet_total: 9_999_999_00,
      net_income: 9_999_999_00,
      ebit: null,
      ebitda: null,
      revenue: 9_999_999_00,
      equity: null,
      financial_debt: null,
      bank_debt: null,
    },
  ],
};

describe("indicatorsToYears", () => {
  it("converts cents to EUR, keys by fiscal-year end, keeps nulls absent", () => {
    const years = indicatorsToYears(FIN_RESPONSE);
    expect(years.map((y) => y.year)).toEqual([2023, 2022]);
    const y23 = years[0];
    expect(y23.currency).toBe("EUR");
    expect(y23.revenue).toBe(250_000_0);
    expect(y23.netIncome).toBeCloseTo(123_456.78);
    expect(y23.totalAssets).toBeCloseTo(512_345.67);
    expect(y23.ebit).toBeUndefined();
    expect(y23.debt).toBe(80_000); // financial_debt preferred over bank_debt
    const y22 = years[1];
    expect(y22.debt).toBe(60_000); // bank_debt fallback
    expect(y22.revenue).toBeUndefined();
  });

  it("skips consolidated reports (never blends group accounts into the entity)", () => {
    const years = indicatorsToYears(FIN_RESPONSE);
    // The consolidated 2023 report's 9,999,999.00 figures must not appear.
    expect(years[0].revenue).not.toBeCloseTo(9_999_999);
    expect(years.every((y) => (y.netIncome ?? 0) < 9_000_000)).toBe(true);
  });

  it("returns empty for all-null indicator rows", () => {
    const years = indicatorsToYears({
      reports: [{ report_id: "x", consolidated: false, report_end_date: "2023-12-31" }],
      indicators: [
        {
          date: "2023-12-31",
          report_id: "x",
          balance_sheet_total: null,
          net_income: null,
          ebit: null,
          ebitda: null,
          revenue: null,
          equity: null,
          financial_debt: null,
          bank_debt: null,
        },
      ],
    });
    expect(years).toEqual([]);
  });
});

// ------------------------------------------------------------ lookup-due

describe("openRegisterLookupDue", () => {
  const row = { registryKey: "DE:B2609:HRB440524", provJson: "{}" };

  beforeEach(() => {
    process.env.OPENREGISTER_API_KEY = "test-key-not-real";
  });
  afterEach(() => {
    delete process.env.OPENREGISTER_API_KEY;
  });

  it("is disabled entirely without the env key", () => {
    delete process.env.OPENREGISTER_API_KEY;
    expect(openRegisterEnabled()).toBe(false);
    expect(openRegisterLookupDue(row, 0)).toBe(false);
  });

  it("due for a DE company with no financials and no lookup marker", () => {
    expect(openRegisterLookupDue(row, 0)).toBe(true);
  });

  it("not due when financials rows already exist", () => {
    expect(openRegisterLookupDue(row, 2)).toBe(false);
  });

  it("not due for non-German keys", () => {
    expect(openRegisterLookupDue({ ...row, registryKey: "FR:820789295" }, 0)).toBe(false);
  });

  it("backs off inside the 30-day window after a conclusive lookup, then re-checks", () => {
    const now = Date.now();
    const fresh = JSON.stringify({
      financialsLookup: { source: "openregister", ref: "no reports", fetchedAt: new Date(now - 5 * DAY_MS).toISOString() },
    });
    const stale = JSON.stringify({
      financialsLookup: { source: "openregister", ref: "no reports", fetchedAt: new Date(now - 45 * DAY_MS).toISOString() },
    });
    expect(openRegisterLookupDue({ ...row, provJson: fresh }, 0, now)).toBe(false);
    expect(openRegisterLookupDue({ ...row, provJson: stale }, 0, now)).toBe(true);
  });
});

// ------------------------------------------------------------ step (stubbed fetch)

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("openRegisterStep (fetch stubbed — no live calls)", () => {
  let db: DB;

  beforeEach(() => {
    process.env.OPENREGISTER_API_KEY = "test-key-not-real";
    // politeFetch keeps a process-global response cache + host throttle —
    // clear both so each test sees its own stubbed responses without delays.
    const g = globalThis as unknown as {
      __dsHttpCache?: Map<string, unknown>;
      __dsHostLast?: Map<string, number>;
    };
    g.__dsHttpCache?.clear();
    g.__dsHostLast?.clear();
    db = makeDb();
    persistCompany(db, germanCompany);
  });
  afterEach(() => {
    delete process.env.OPENREGISTER_API_KEY;
    vi.unstubAllGlobals();
  });

  function companyRow() {
    const row = db
      .select()
      .from(schema.companies)
      .where(eq(schema.companies.registryKey, germanCompany.registryKey))
      .get();
    if (!row) throw new Error("fixture company missing");
    return row;
  }

  it("persists filed years with openregister provenance incl. filing refs", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: URL | RequestInfo) => {
        const u = String(url);
        if (u.includes("/v1/autocomplete/company")) return jsonResponse(200, { results: [HIT] });
        if (u.includes("/financials")) return jsonResponse(200, FIN_RESPONSE);
        throw new Error(`unexpected fetch ${u}`);
      }),
    );
    const row = companyRow();
    const stored = await openRegisterStep(db, row);
    expect(stored).toBe(true);

    const fins = db.select().from(schema.financials).where(eq(schema.financials.companyId, row.id)).all();
    expect(fins).toHaveLength(2);
    expect(fins.every((f) => f.source === "openregister")).toBe(true);
    expect(fins.every((f) => f.ref.includes("api.openregister.de"))).toBe(true);
    expect(fins.every((f) => f.ref.includes("Bundesanzeiger"))).toBe(true);
    expect(fins.every((f) => f.fetchedAt.length > 0)).toBe(true);

    // Registry-owned identity fields stay untouched (merge rule).
    const after = companyRow();
    const prov = JSON.parse(after.provJson) as Record<string, { source: string }>;
    expect(prov.name.source).toBe("de-handelsregister");
    // Lookup marker recorded — not due again inside the TTL.
    expect(openRegisterLookupDue(after, fins.length)).toBe(false);
  });

  it("records observed absence on 404 and backs off without fabricating", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: URL | RequestInfo) => {
        const u = String(url);
        if (u.includes("/v1/autocomplete/company")) return jsonResponse(200, { results: [HIT] });
        if (u.includes("/financials")) return jsonResponse(404, {});
        throw new Error(`unexpected fetch ${u}`);
      }),
    );
    const row = companyRow();
    expect(await openRegisterStep(db, row)).toBe(false);
    expect(db.select().from(schema.financials).all()).toHaveLength(0);
    expect(openRegisterLookupDue(companyRow(), 0)).toBe(false); // conclusive absence recorded
  });

  it("treats credit exhaustion (402) as non-conclusive — retries later, no marker", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(402, { error: "insufficient credits" })),
    );
    const row = companyRow();
    expect(await openRegisterStep(db, row)).toBe(false);
    expect(openRegisterLookupDue(companyRow(), 0)).toBe(true); // still due
  });

  it("records a refusal when no hit is attributable (never guesses)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: URL | RequestInfo) => {
        const u = String(url);
        if (u.includes("/v1/autocomplete/company")) {
          return jsonResponse(200, { results: [{ ...HIT, name: "Ganz Andere GmbH" }] });
        }
        throw new Error(`financials must not be fetched without a match: ${u}`);
      }),
    );
    const row = companyRow();
    expect(await openRegisterStep(db, row)).toBe(false);
    expect(db.select().from(schema.financials).all()).toHaveLength(0);
    expect(openRegisterLookupDue(companyRow(), 0)).toBe(false); // refusal is conclusive for the window
  });
});
