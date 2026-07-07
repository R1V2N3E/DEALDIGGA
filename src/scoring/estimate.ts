import type { FinancialEstimate, NormalizedCompany } from "@/lib/types";
import { naceLabel } from "@/lib/nace";

/**
 * Financial estimator for companies without filed accounts.
 * Rough EU SME benchmarks per NACE division: revenue per employee (EUR) and
 * net margin band. Deliberately wide; the output is a range with an explicit
 * basis string and is always flagged as an estimate downstream.
 */

interface Benchmark {
  revenuePerEmployee: number;
  netMarginLow: number;
  netMarginHigh: number;
}

const DEFAULT_BENCHMARK: Benchmark = {
  revenuePerEmployee: 150_000,
  netMarginLow: 0.03,
  netMarginHigh: 0.08,
};

const BENCHMARKS: Record<string, Benchmark> = {
  "10": { revenuePerEmployee: 250_000, netMarginLow: 0.03, netMarginHigh: 0.07 },
  "16": { revenuePerEmployee: 180_000, netMarginLow: 0.03, netMarginHigh: 0.08 },
  "22": { revenuePerEmployee: 200_000, netMarginLow: 0.04, netMarginHigh: 0.09 },
  "25": { revenuePerEmployee: 160_000, netMarginLow: 0.04, netMarginHigh: 0.09 },
  "26": { revenuePerEmployee: 220_000, netMarginLow: 0.05, netMarginHigh: 0.12 },
  "27": { revenuePerEmployee: 210_000, netMarginLow: 0.04, netMarginHigh: 0.1 },
  "28": { revenuePerEmployee: 200_000, netMarginLow: 0.04, netMarginHigh: 0.09 },
  "33": { revenuePerEmployee: 150_000, netMarginLow: 0.04, netMarginHigh: 0.09 },
  "38": { revenuePerEmployee: 180_000, netMarginLow: 0.05, netMarginHigh: 0.1 },
  "41": { revenuePerEmployee: 220_000, netMarginLow: 0.02, netMarginHigh: 0.06 },
  "42": { revenuePerEmployee: 230_000, netMarginLow: 0.02, netMarginHigh: 0.06 },
  "43": { revenuePerEmployee: 150_000, netMarginLow: 0.03, netMarginHigh: 0.08 },
  "45": { revenuePerEmployee: 300_000, netMarginLow: 0.015, netMarginHigh: 0.04 },
  "46": { revenuePerEmployee: 400_000, netMarginLow: 0.015, netMarginHigh: 0.04 },
  "47": { revenuePerEmployee: 250_000, netMarginLow: 0.01, netMarginHigh: 0.03 },
  "49": { revenuePerEmployee: 120_000, netMarginLow: 0.02, netMarginHigh: 0.06 },
  "52": { revenuePerEmployee: 170_000, netMarginLow: 0.03, netMarginHigh: 0.07 },
  "55": { revenuePerEmployee: 70_000, netMarginLow: 0.03, netMarginHigh: 0.08 },
  "56": { revenuePerEmployee: 55_000, netMarginLow: 0.02, netMarginHigh: 0.06 },
  "62": { revenuePerEmployee: 130_000, netMarginLow: 0.08, netMarginHigh: 0.15 },
  "63": { revenuePerEmployee: 140_000, netMarginLow: 0.07, netMarginHigh: 0.14 },
  "69": { revenuePerEmployee: 130_000, netMarginLow: 0.1, netMarginHigh: 0.2 },
  "70": { revenuePerEmployee: 140_000, netMarginLow: 0.08, netMarginHigh: 0.16 },
  "71": { revenuePerEmployee: 120_000, netMarginLow: 0.06, netMarginHigh: 0.12 },
  "73": { revenuePerEmployee: 150_000, netMarginLow: 0.05, netMarginHigh: 0.12 },
  "74": { revenuePerEmployee: 120_000, netMarginLow: 0.06, netMarginHigh: 0.13 },
  "77": { revenuePerEmployee: 250_000, netMarginLow: 0.05, netMarginHigh: 0.12 },
  "78": { revenuePerEmployee: 80_000, netMarginLow: 0.02, netMarginHigh: 0.05 },
  "80": { revenuePerEmployee: 55_000, netMarginLow: 0.03, netMarginHigh: 0.07 },
  "81": { revenuePerEmployee: 45_000, netMarginLow: 0.03, netMarginHigh: 0.07 },
  "82": { revenuePerEmployee: 90_000, netMarginLow: 0.04, netMarginHigh: 0.09 },
  "86": { revenuePerEmployee: 90_000, netMarginLow: 0.04, netMarginHigh: 0.09 },
  "87": { revenuePerEmployee: 60_000, netMarginLow: 0.03, netMarginHigh: 0.07 },
  "95": { revenuePerEmployee: 110_000, netMarginLow: 0.04, netMarginHigh: 0.09 },
  "96": { revenuePerEmployee: 70_000, netMarginLow: 0.04, netMarginHigh: 0.1 },
};

export function benchmarkFor(industryCode: string | undefined): Benchmark & { division?: string } {
  if (!industryCode) return DEFAULT_BENCHMARK;
  const division = industryCode.replace(/[^0-9]/g, "").slice(0, 2);
  return { ...(BENCHMARKS[division] ?? DEFAULT_BENCHMARK), division };
}

export function estimateFinancials(company: NormalizedCompany): FinancialEstimate | undefined {
  const emp = company.employees?.value;
  if (!emp) return undefined;
  const low = emp.count ?? emp.min;
  const high = emp.count ?? emp.max ?? emp.min;
  if (!low || !high) return undefined;

  const code = company.industry?.value.code;
  const b = benchmarkFor(code);
  const revenueLowEur = low * b.revenuePerEmployee * 0.6;
  const revenueHighEur = high * b.revenuePerEmployee * 1.4;
  const industryText = naceLabel(code) ?? (code ? `NACE ${code}` : "generic SME");

  return {
    revenueLowEur,
    revenueHighEur,
    netIncomeLowEur: revenueLowEur * b.netMarginLow,
    netIncomeHighEur: revenueHighEur * b.netMarginHigh,
    basis: `${low === high ? low : `${low}–${high}`} employees × ${industryText} benchmarks (~€${Math.round(
      b.revenuePerEmployee / 1000,
    )}k revenue/employee, ${(b.netMarginLow * 100).toFixed(0)}–${(b.netMarginHigh * 100).toFixed(0)}% net margin)`,
  };
}
