import { describe, expect, it } from "vitest";
import {
  COLUMN_SETS,
  DEFAULT_STATE,
  PINNED_COLUMNS,
  activeFilterCount,
  columnsForSet,
  parseScreenerParams,
  screenerQueryKey,
  serializeScreenerParams,
  type ScreenerState,
} from "@/lib/screener-params";

/** URL-state contract (ux charter §3 S6): reproducible, tolerant, stable. */

function parse(qs: string) {
  return parseScreenerParams(new URLSearchParams(qs));
}

describe("screener URL state", () => {
  it("parses an empty query to the default state", () => {
    expect(parse("")).toEqual(DEFAULT_STATE);
  });

  it("serializes the default state to an empty query", () => {
    expect(serializeScreenerParams(DEFAULT_STATE).toString()).toBe("");
  });

  it("round-trips a fully loaded state", () => {
    const state: ScreenerState = {
      thesis: 3,
      q: "rør",
      countries: ["NO", "DE"],
      sectors: ["43", "25"],
      statuses: ["ranked", "enrich", "unscored"],
      tiers: ["A", "B"],
      scoreMin: 45,
      scoreMax: 90,
      dcMin: 0.35,
      dcMax: 0.8,
      profitBands: ["500k-1m", "1m-3m"],
      ownerAgeBands: ["60-64", "65p"],
      empBands: ["10-24"],
      flags: ["G1", "warn.cp.fdi_screening"],
      sort: "ownerAge",
      dir: "asc",
      set: "succession",
      cols: ["ownerAge", "successor"],
      density: "compact",
    };
    const qs = serializeScreenerParams(state).toString();
    expect(parse(qs)).toEqual(state);
  });

  it("ignores unknown params and drops malformed values (never fatal)", () => {
    const state = parse(
      "utm_source=x&country=NO,Deutschland&tier=A,Z&sort=nonsense&smin=abc&dcmax=7&status=ranked,bogus&set=wat",
    );
    expect(state.countries).toEqual(["NO"]);
    expect(state.tiers).toEqual(["A"]);
    expect(state.sort).toBe("dealScore");
    expect(state.scoreMin).toBeUndefined();
    expect(state.dcMax).toBe(1); // clamped into range
    expect(state.statuses).toEqual(["ranked"]);
    expect(state.set).toBe("overview");
  });

  it("reads legacy discovery params (thesisId, minScore)", () => {
    const state = parse("thesisId=2&minScore=60");
    expect(state.thesis).toBe(2);
    expect(state.scoreMin).toBe(60);
  });

  it("round-trips the active saved-view marker (S7) and drops junk ids", () => {
    expect(parse("view=12").view).toBe(12);
    expect(parse("view=abc").view).toBeUndefined();
    const qs = serializeScreenerParams({ ...DEFAULT_STATE, view: 12 }).toString();
    expect(qs).toBe("view=12");
  });

  it("keeps cols scoped to the active set's column ids", () => {
    const state = parse("set=financial&cols=revenue,ownerAge,nonsense");
    expect(state.cols).toEqual(["revenue"]);
  });

  it("query key ignores presentation-only state (set/cols/density/view)", () => {
    const a = screenerQueryKey({ ...DEFAULT_STATE, set: "overview", density: "default" });
    const b = screenerQueryKey({
      ...DEFAULT_STATE,
      set: "standout",
      cols: ["patents"],
      density: "compact",
      view: 4,
    });
    expect(a).toBe(b);
    const c = screenerQueryKey({ ...DEFAULT_STATE, countries: ["NO"] });
    expect(c).not.toBe(a);
  });

  it("counts active filters for the rail badge", () => {
    expect(activeFilterCount(DEFAULT_STATE)).toBe(0);
    expect(
      activeFilterCount({ ...DEFAULT_STATE, q: "x", countries: ["NO", "FR"], scoreMin: 50 }),
    ).toBe(4);
  });
});

describe("column sets (charter §3 S3)", () => {
  it("pins company, DealScore, dims and status in every set", () => {
    for (const set of ["overview", "financial", "succession", "standout"] as const) {
      const ids = columnsForSet(set).map((c) => c.id);
      for (const pinned of PINNED_COLUMNS) expect(ids).toContain(pinned.id);
    }
  });

  it("filters optional columns via cols and never drops pinned ones", () => {
    const ids = columnsForSet("financial", ["revenue"]).map((c) => c.id);
    expect(ids).toContain("revenue");
    expect(ids).not.toContain("margin");
    expect(ids).toContain("dealScore");
    expect(ids.length).toBe(PINNED_COLUMNS.length + 1);
  });

  it("declares the four charter sets", () => {
    expect(Object.keys(COLUMN_SETS)).toEqual(["overview", "financial", "succession", "standout"]);
  });
});
