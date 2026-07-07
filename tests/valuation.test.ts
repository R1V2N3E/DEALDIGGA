import { describe, expect, it } from "vitest";
import { computeDeal, DEFAULT_DEAL_ASSUMPTIONS, irr } from "@/lib/valuation";

describe("computeDeal", () => {
  it("computes the user's canonical example: 5x on €5M profit", () => {
    const deal = computeDeal({ ...DEFAULT_DEAL_ASSUMPTIONS, profit: 5_000_000, multiple: 5 });
    expect(deal.price).toBe(25_000_000);
    expect(deal.bankDebt).toBeCloseTo(12_500_000);
    expect(deal.sellerNote).toBeCloseTo(5_000_000);
    expect(deal.equity).toBeCloseTo(7_500_000);
    expect(deal.dscr).toBeGreaterThan(1.5);
    expect(deal.irr).not.toBeNull();
    expect(deal.irr!).toBeGreaterThan(0.15);
    expect(deal.moic).toBeGreaterThan(1.5);
  });

  it("all-equity deal has no debt service", () => {
    const deal = computeDeal({
      ...DEFAULT_DEAL_ASSUMPTIONS,
      profit: 1_000_000,
      multiple: 4,
      bankDebtPct: 0,
      sellerNotePct: 0,
    });
    expect(deal.annualDebtService).toBe(0);
    expect(deal.equity).toBe(4_000_000);
  });
});

describe("irr", () => {
  it("finds the rate for a simple doubling over 5 years", () => {
    const rate = irr([-100, 0, 0, 0, 0, 200]);
    expect(rate).not.toBeNull();
    expect(rate!).toBeCloseTo(Math.pow(2, 1 / 5) - 1, 2);
  });

  it("returns null when no sign change", () => {
    expect(irr([100, 50, 50])).toBeNull();
  });
});
