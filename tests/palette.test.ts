import { describe, expect, it } from "vitest";
import {
  NAV_TARGETS,
  escapeLike,
  filterByQuery,
  gTargetRoute,
  rankMatch,
} from "@/lib/palette";

/** Command palette + `g` navigation contract (ux charter §1.1, R-01). */

describe("g-prefixed navigation map", () => {
  it("maps the charter §1.1 keys to their routes", () => {
    expect(gTargetRoute("d")).toBe("/"); // chat-first home (R-10); `g d` kept for muscle memory
    expect(gTargetRoute("o")).toBe("/overview"); // KPI dashboard moved here in R-10
    expect(gTargetRoute("s")).toBe("/screener");
    expect(gTargetRoute("t")).toBe("/theses");
    expect(gTargetRoute("p")).toBe("/pipeline");
    expect(gTargetRoute("w")).toBe("/alerts");
    expect(gTargetRoute(",")).toBe("/settings");
  });

  it("leaves reserved keys unbound until their routes exist (no dead ends)", () => {
    expect(gTargetRoute("c")).toBeNull(); // Companies index — not shipped
    expect(gTargetRoute("v")).toBeNull(); // Valuation — not shipped
    expect(gTargetRoute("z")).toBeNull();
  });

  it("keeps ids, routes and g-keys unique", () => {
    const ids = NAV_TARGETS.map((t) => t.id);
    const keys = NAV_TARGETS.map((t) => t.gKey);
    const routes = NAV_TARGETS.map((t) => t.route);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(keys).size).toBe(keys.length);
    expect(new Set(routes).size).toBe(routes.length);
    for (const route of routes) expect(route.startsWith("/")).toBe(true);
  });
});

describe("palette fuzzy ranking", () => {
  it("ranks exact > prefix > word-prefix > substring > keyword > subsequence", () => {
    const exact = rankMatch("pipeline", "Pipeline");
    const prefix = rankMatch("pipe", "Pipeline");
    const wordPrefix = rankMatch("box", "Buy-Boxes");
    const substring = rankMatch("ttings", "Settings");
    const keyword = rankMatch("kanban", "Pipeline", ["kanban", "deals"]);
    const subsequence = rankMatch("scnr", "Screener");
    expect(exact).toBeGreaterThan(prefix);
    expect(prefix).toBeGreaterThan(wordPrefix);
    expect(wordPrefix).toBeGreaterThan(substring);
    expect(substring).toBeGreaterThan(keyword);
    expect(keyword).toBeGreaterThan(subsequence);
    expect(subsequence).toBeGreaterThan(0);
  });

  it("is case-insensitive and returns 0 on a miss", () => {
    expect(rankMatch("SCREEN", "Screener")).toBeGreaterThan(0);
    expect(rankMatch("xyz", "Screener", ["targets"])).toBe(0);
  });

  it("matches everything on an empty query", () => {
    expect(rankMatch("", "Anything")).toBeGreaterThan(0);
    expect(rankMatch("   ", "Anything")).toBeGreaterThan(0);
  });

  it("filterByQuery keeps declaration order for empty queries and ties", () => {
    const items = NAV_TARGETS.map((t) => t.id);
    const all = filterByQuery(NAV_TARGETS, "", (t) => ({ label: t.label, keywords: t.keywords }));
    expect(all.map((t) => t.id)).toEqual(items);
  });

  it("filterByQuery ranks direct label hits above keyword hits and drops misses", () => {
    const res = filterByQuery(NAV_TARGETS, "s", (t) => ({
      label: t.label,
      keywords: t.keywords,
    }));
    // Screener + Settings start with "s" — they must outrank keyword matches.
    expect(res.slice(0, 2).map((t) => t.id).sort()).toEqual(["screener", "settings"]);
    expect(res.length).toBeGreaterThan(0);
    const zero = filterByQuery(NAV_TARGETS, "qqq", (t) => ({ label: t.label }));
    expect(zero).toEqual([]);
  });

  it("finds the watchtower under its alert alias", () => {
    const res = filterByQuery(NAV_TARGETS, "alerts", (t) => ({
      label: t.label,
      keywords: t.keywords,
    }));
    expect(res[0]?.id).toBe("watchtower");
  });
});

describe("escapeLike", () => {
  it("escapes LIKE wildcards and the escape character itself", () => {
    expect(escapeLike("100%_\\x")).toBe("100\\%\\_\\\\x");
    expect(escapeLike("plain")).toBe("plain");
  });
});
