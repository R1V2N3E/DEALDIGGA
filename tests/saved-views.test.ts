import { beforeAll, describe, expect, it } from "vitest";
import path from "node:path";
import Database from "better-sqlite3";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import * as schema from "@/db/schema";
import type { DB } from "@/db";
import {
  createSavedView,
  deleteSavedView,
  getSavedView,
  listSavedViews,
  savedViewNameExists,
  setSavedViewFields,
} from "@/db/saved-views";
import { createSavedViewInput, firstIssue, patchSavedViewInput } from "@/lib/saved-views";
import {
  DEFAULT_STATE,
  normalizeSavedViewState,
  parseScreenerParams,
  savedViewHref,
  savedViewPayload,
  serializeScreenerParams,
  stripSavedViewMetaParams,
  viewsForScope,
  type ScreenerState,
} from "@/lib/screener-params";

/**
 * Saved views (ux charter §3 S7, roadmap R-03b): zod boundary posture
 * (reject junk a tolerant parse would silently drop, tolerate unknown
 * params), storage round-trip fidelity, and per-thesis scoping in SQL
 * over an in-memory database built from the real migration chain.
 */

// ------------------------------------------------------------ zod boundary

describe("saved-view create payload (zod boundary)", () => {
  const valid = { name: "Nordic plumbing 60+", state: "country=NO&age=60-64,65p&sort=ownerAge&dir=asc" };

  it("accepts a valid payload and trims the name", () => {
    const res = createSavedViewInput.safeParse({ ...valid, name: "  Nordic  " });
    expect(res.success).toBe(true);
    if (res.success) expect(res.data.name).toBe("Nordic");
  });

  it("rejects an empty or oversize name", () => {
    expect(createSavedViewInput.safeParse({ ...valid, name: "   " }).success).toBe(false);
    expect(createSavedViewInput.safeParse({ ...valid, name: "x".repeat(61) }).success).toBe(false);
  });

  it("rejects a missing or oversize state", () => {
    expect(createSavedViewInput.safeParse({ name: "v" }).success).toBe(false);
    expect(
      createSavedViewInput.safeParse({ name: "v", state: `q=${"x".repeat(2049)}` }).success,
    ).toBe(false);
  });

  it("accepts the empty state (a view of the default screen)", () => {
    expect(createSavedViewInput.safeParse({ name: "v", state: "" }).success).toBe(true);
  });

  it.each([
    ["sort=nonsense", "sort"],
    ["dir=down", "dir"],
    ["set=wat", "set"],
    ["density=cozy", "density"],
    ["smin=abc", "smin"],
    ["dcmax=", "dcmax"],
    ["tier=A,Z", "tier"],
    ["country=Deutschland", "country"],
    ["sector=4321", "sector"],
    ["status=bogus", "status"],
    ["profit=42", "profit"],
    ["age=teen", "age"],
    ["emp=huge", "emp"],
    ["set=financial&cols=ownerAge", "cols"], // succession column in the financial set
    ["thesis=abc", "thesis"],
    ["view=x", "view"],
  ])("rejects junk a tolerant parse would silently drop: %s", (state, key) => {
    const res = createSavedViewInput.safeParse({ name: "v", state });
    expect(res.success).toBe(false);
    if (!res.success) expect(firstIssue(res.error)).toContain(key);
  });

  it("tolerates params unknown to this version (S6 forward-compat)", () => {
    const res = createSavedViewInput.safeParse({
      name: "v",
      state: "country=NO&futureParam=1&utm_source=x",
    });
    expect(res.success).toBe(true);
  });

  it("accepts out-of-range numbers the parser clamps rather than drops", () => {
    expect(createSavedViewInput.safeParse({ name: "v", state: "dcmax=7&smin=-5" }).success).toBe(true);
  });
});

describe("saved-view patch payload (zod boundary)", () => {
  it("rejects an empty patch", () => {
    expect(patchSavedViewInput.safeParse({}).success).toBe(false);
  });

  it("accepts each field alone", () => {
    expect(patchSavedViewInput.safeParse({ name: "renamed" }).success).toBe(true);
    expect(patchSavedViewInput.safeParse({ state: "tier=A" }).success).toBe(true);
    expect(patchSavedViewInput.safeParse({ isDefault: true }).success).toBe(true);
  });

  it("still validates junk state on patch", () => {
    expect(patchSavedViewInput.safeParse({ state: "sort=nonsense" }).success).toBe(false);
  });
});

// ------------------------------------------------------- storage round-trip

describe("saved-view state round-trip", () => {
  const state: ScreenerState = {
    ...DEFAULT_STATE,
    thesis: 7,
    view: 3,
    q: "rør",
    countries: ["NO"],
    tiers: ["A", "B"],
    dcMin: 0.35,
    sort: "ownerAge",
    dir: "asc",
    set: "succession",
    cols: ["ownerAge", "successor"],
    density: "compact",
  };

  it("save → load reproduces identical params (minus meta, which the row carries)", () => {
    // Save path: client serializes, server strips meta params, stores.
    const submitted = serializeScreenerParams(state).toString();
    const stored = stripSavedViewMetaParams(submitted);
    // Load path: stored state + row thesis + view marker → parse.
    const sp = new URLSearchParams(stored);
    sp.set("thesis", "7");
    sp.set("view", "3");
    expect(parseScreenerParams(sp)).toEqual(state);
  });

  it("savedViewPayload equals the stored form of the current state", () => {
    expect(savedViewPayload(state)).toBe(
      stripSavedViewMetaParams(serializeScreenerParams(state).toString()),
    );
  });

  it("normalization is order-insensitive and blind to unknown params (dirty check)", () => {
    expect(normalizeSavedViewState("tier=A&country=NO&future=1")).toBe(
      normalizeSavedViewState("country=NO&tier=A"),
    );
    expect(normalizeSavedViewState("country=NO")).not.toBe(normalizeSavedViewState("country=DK"));
    expect(normalizeSavedViewState("")).toBe("");
  });

  it("stripSavedViewMetaParams preserves unknown params verbatim", () => {
    expect(stripSavedViewMetaParams("thesis=1&view=2&country=NO&futureParam=9")).toBe(
      "country=NO&futureParam=9",
    );
  });
});

// --------------------------------------------------------- SQL scoping

let db: DB;

const now = "2026-07-07T00:00:00Z";

beforeAll(() => {
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: path.join(__dirname, "..", "drizzle") });
  const weights = JSON.stringify({ aq: 0.4, cp: 0.3, so: 0.3 });
  db.insert(schema.theses)
    .values([
      { id: 1, name: "Nordic services", weightsJson: weights, createdAt: now, updatedAt: now },
      { id: 2, name: "DACH industrials", weightsJson: weights, createdAt: now, updatedAt: now },
    ])
    .run();
});

describe("saved-view persistence (per-thesis scoping in SQL)", () => {
  it("creates and lists views per thesis scope, including the thesis-less scope", () => {
    const a = createSavedView(db, { thesisId: 1, name: "Owner 60+", state: "age=60-64,65p" });
    const b = createSavedView(db, { thesisId: 1, name: "A-tier only", state: "tier=A" });
    const c = createSavedView(db, { thesisId: 2, name: "Machining", state: "sector=25" });
    const none = createSavedView(db, { thesisId: null, name: "Everything NO", state: "country=NO" });

    expect(a.thesisName).toBe("Nordic services");
    expect(none.thesisName).toBeNull();

    expect(listSavedViews(db, 1).map((v) => v.id).sort()).toEqual([a.id, b.id].sort());
    expect(listSavedViews(db, 2).map((v) => v.id)).toEqual([c.id]);
    expect(listSavedViews(db, null).map((v) => v.id)).toEqual([none.id]);
    expect(listSavedViews(db)).toHaveLength(4);
    // Case-insensitive name order within a scope.
    expect(listSavedViews(db, 1).map((v) => v.name)).toEqual(["A-tier only", "Owner 60+"]);
  });

  it("checks name collisions case-insensitively within one scope only", () => {
    expect(savedViewNameExists(db, 1, "owner 60+")).toBe(true);
    expect(savedViewNameExists(db, 2, "Owner 60+")).toBe(false);
    expect(savedViewNameExists(db, null, "everything no")).toBe(true);
    const own = listSavedViews(db, 1).find((v) => v.name === "Owner 60+")!;
    expect(savedViewNameExists(db, 1, "Owner 60+", own.id)).toBe(false);
  });

  it("keeps at most one default per scope, transactionally", () => {
    const [first, second] = listSavedViews(db, 1);
    setSavedViewFields(db, first.id, { isDefault: true });
    expect(getSavedView(db, first.id)?.isDefault).toBe(true);

    setSavedViewFields(db, second.id, { isDefault: true });
    expect(getSavedView(db, second.id)?.isDefault).toBe(true);
    expect(getSavedView(db, first.id)?.isDefault).toBe(false);
    // Defaults sort first within their scope.
    expect(listSavedViews(db, 1)[0].id).toBe(second.id);

    // Another scope's default is untouched.
    const other = listSavedViews(db, 2)[0];
    setSavedViewFields(db, other.id, { isDefault: true });
    expect(getSavedView(db, second.id)?.isDefault).toBe(true);
  });

  it("renames and re-captures state without changing the thesis scope", () => {
    const view = createSavedView(db, { thesisId: 2, name: "Temp", state: "tier=B" });
    const updated = setSavedViewFields(db, view.id, { name: "Renamed", state: "tier=A,B" });
    expect(updated?.name).toBe("Renamed");
    expect(updated?.state).toBe("tier=A,B");
    expect(updated?.thesisId).toBe(2);
    expect(deleteSavedView(db, view.id)).toBe(true);
    expect(deleteSavedView(db, view.id)).toBe(false);
  });

  it("cascades with the thesis (FK from migration 0009)", () => {
    const doomed = createSavedView(db, { thesisId: 2, name: "Doomed", state: "" });
    db.delete(schema.theses).where(eq(schema.theses.id, 2)).run();
    expect(getSavedView(db, doomed.id)).toBeUndefined();
    expect(listSavedViews(db, 2)).toHaveLength(0);
  });

  it("round-trips a stored view through savedViewHref back to identical params", () => {
    const state: ScreenerState = {
      ...DEFAULT_STATE,
      thesis: 1,
      countries: ["NO", "DK"],
      statuses: ["ranked"],
      sort: "dc",
      dir: "desc",
    };
    const view = createSavedView(db, {
      thesisId: 1,
      name: "Href round-trip",
      state: savedViewPayload(state),
    });
    const href = savedViewHref(view);
    const parsed = parseScreenerParams(new URL(href, "http://localhost").searchParams);
    expect(parsed).toEqual({ ...state, view: view.id });
  });

  it("scopes a client-side list the same way the SQL does", () => {
    const all = listSavedViews(db);
    expect(viewsForScope(all, 1).map((v) => v.id).sort()).toEqual(
      listSavedViews(db, 1).map((v) => v.id).sort(),
    );
    expect(viewsForScope(all, undefined).map((v) => v.id).sort()).toEqual(
      listSavedViews(db, null).map((v) => v.id).sort(),
    );
  });
});
