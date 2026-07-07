import { describe, expect, it } from "vitest";
import { deterministicParseQuery } from "@/ai/features";

describe("deterministicParseQuery", () => {
  it("parses the canonical searcher query", () => {
    const p = deterministicParseQuery("plumbing companies in Norway, profit over 500k, owner 60+");
    expect(p.countries).toContain("NO");
    expect(p.profitMinEur).toBe(500_000);
    expect(p.ownerAgeMin).toBe(60);
    expect(p.naceCodes).toContain("43.22");
  });

  it("parses profit ranges in millions", () => {
    const p = deterministicParseQuery("companies in France with profit between 1m and 5m");
    expect(p.countries).toContain("FR");
    expect(p.profitMinEur).toBe(1_000_000);
    expect(p.profitMaxEur).toBe(5_000_000);
  });

  it("parses employee ranges", () => {
    const p = deterministicParseQuery("German machinery firms with 20-200 employees");
    expect(p.countries).toContain("DE");
    expect(p.employeesMin).toBe(20);
    expect(p.employeesMax).toBe(200);
  });

  it("falls back to keywords when nothing structured is found", () => {
    const p = deterministicParseQuery("something something bakery");
    expect(p.interpretation.length).toBeGreaterThan(0);
  });
});
