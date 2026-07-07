import { describe, expect, it } from "vitest";
import {
  ageBracket,
  formatApproxEur,
  formatMoney,
  formatMoneyRange,
  formatPercent,
} from "@/lib/format";

/** Financial formatting per ux charter §4.5. */

describe("format helpers", () => {
  it("formats compact currency with one decimal and explicit unit", () => {
    expect(formatMoney(4_700_000)).toBe("€4.7M");
    expect(formatMoney(950_000)).toBe("€950K");
  });

  it("renders missing money as an em dash, never 0 or N/A", () => {
    expect(formatMoney(null)).toBe("—");
    expect(formatMoney(undefined)).toBe("—");
    expect(formatMoneyRange(null, 100)).toBe("—");
  });

  it("formats ranges with an en dash and no spaces", () => {
    expect(formatMoneyRange(900_000, 1_600_000)).toBe("€900K–€1.6M");
  });

  it("prefixes converted values with ≈ and leaves native EUR plain", () => {
    expect(formatApproxEur(2_100_000, "NOK")).toBe("≈€2.1M");
    expect(formatApproxEur(2_100_000, "EUR")).toBe("€2.1M");
    expect(formatApproxEur(null, "NOK")).toBe("—");
  });

  it("formats percentages with one decimal and signed deltas with unit", () => {
    expect(formatPercent(0.196)).toBe("19.6%");
    expect(formatPercent(0.06, { signed: true, suffix: "/y" })).toBe("+6.0%/y");
    expect(formatPercent(-0.032, { signed: true, suffix: "/y" })).toBe("-3.2%/y");
    expect(formatPercent(null)).toBe("—");
  });

  it("brackets officer ages for the grid (U10 minimization)", () => {
    expect(ageBracket(63)).toBe("60–64");
    expect(ageBracket(60)).toBe("60–64");
    expect(ageBracket(29)).toBe("under 30");
    expect(ageBracket(84)).toBe("80+");
    expect(ageBracket(null)).toBe("—");
    expect(ageBracket(undefined)).toBe("—");
  });
});
