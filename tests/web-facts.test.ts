import { describe, expect, it } from "vitest";
import { describeWebFact, humanizeKey } from "@/lib/web-facts";

/**
 * Web-signal display mapping (R-04 scope 3). Values mirror the shapes
 * documented in src/connectors/webscan-extract.ts — synthetic inputs only.
 */

describe("describeWebFact — known keys", () => {
  it("renders ladder values as readable text", () => {
    const d = describeWebFact("revenue_model", "mixed");
    expect(d.label).toBe("Revenue model");
    expect(d.text).toBe("mixed");
    expect(d.absent).toBe(false);
    expect(describeWebFact("product_offering", "products_and_services").text).toBe(
      "products and services",
    );
  });

  it("renders none_found as an explicit observed-absent state (U9)", () => {
    const d = describeWebFact("digital_channel", "none_found");
    expect(d.absent).toBe(true);
    expect(d.text).toContain("none found");
  });

  it("renders empty JSON arrays as observed-absent, populated ones as items", () => {
    expect(describeWebFact("rnd_signals", "[]").absent).toBe(true);
    const d = describeWebFact("leadership_claims", JSON.stringify(["leading supplier"]));
    expect(d.absent).toBe(false);
    expect(d.items).toEqual(["leading supplier"]);
  });

  it("marks high-barrier certifications and keeps the uncorroborated label", () => {
    const d = describeWebFact(
      "certifications",
      JSON.stringify({ names: ["ATEX", "ISO 9001"], highBarrier: ["ATEX"] }),
    );
    expect(d.label).toContain("claimed");
    expect(d.items).toEqual(["ATEX (high-barrier)", "ISO 9001"]);
    expect(d.text).toContain("uncorroborated");
  });

  it("summarizes structured shapes (engineering roles, export orientation, crawl)", () => {
    expect(describeWebFact("engineering_roles", JSON.stringify({ engineering: 5, total: 7 })).text).toBe(
      "5 of 7 role mentions are engineering",
    );
    const exp = describeWebFact(
      "export_orientation",
      JSON.stringify({ languages: 2, exportSignals: ["worldwide", "worldwide"] }),
    );
    expect(exp.text).toContain("2 site languages");
    expect(exp.text).toContain("worldwide");
    expect(exp.text.match(/worldwide/g)).toHaveLength(1); // deduped
    const crawl = describeWebFact("crawl", JSON.stringify({ pagesFetched: 5, homepageOk: true }));
    expect(crawl.meta).toBe(true);
    expect(crawl.text).toBe("5 pages crawled (robots.txt respected)");
  });

  it("renders a no-export-signal orientation as observed-absent", () => {
    const d = describeWebFact("export_orientation", JSON.stringify({ languages: 1, exportSignals: [] }));
    expect(d.absent).toBe(true);
  });
});

describe("describeWebFact — unknown future keys render generically", () => {
  it("prettifies unknown keys and passes plain values through", () => {
    const d = describeWebFact("patent_families_claimed", "3_families");
    expect(d.label).toBe("Patent families claimed");
    expect(d.text).toBe("3 families");
    expect(d.absent).toBe(false);
  });

  it("handles unknown JSON array and object values without crashing", () => {
    const arr = describeWebFact("new_list_signal", JSON.stringify(["a", "b"]));
    expect(arr.items).toEqual(["a", "b"]);
    const obj = describeWebFact("new_obj_signal", JSON.stringify({ score_hint: 4, tags: ["x", "y"] }));
    expect(obj.text).toContain("Score hint: 4");
    expect(obj.text).toContain("Tags: x, y");
  });

  it("treats none_found uniformly for unknown keys", () => {
    expect(describeWebFact("brand_new_signal", "none_found").absent).toBe(true);
  });
});

describe("humanizeKey", () => {
  it("turns snake_case keys into sentence-case labels", () => {
    expect(humanizeKey("founding_year_claim")).toBe("Founding year claim");
    expect(humanizeKey("web-presence")).toBe("Web presence");
  });
});
