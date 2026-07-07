import type { DealScoreResult, NormalizedCompany } from "@/lib/types";
import { latestFinancial, profitEur, revenueEur, estimateFinancials } from "@/scoring";
import { ageFromBirthYear, countryName, yearsSince } from "@/lib/format";
import { naceLabel } from "@/lib/nace";
import { toEur } from "@/lib/fx";

/**
 * Shared "company facts" extraction used by both the deterministic composer
 * and LLM prompts, so both paths reason over identical evidence.
 */

export interface CompanyFacts {
  name: string;
  country: string;
  countryLabel: string;
  city?: string;
  industry?: string;
  industryCode?: string;
  legalForm?: string;
  ageYears?: number;
  incorporated?: string;
  employeesText?: string;
  website?: string;
  registryUrl?: string;
  status?: string;
  // financial picture (EUR-normalized where possible)
  latestYear?: number;
  revenueEur?: number;
  profitEur?: number;
  profitBasis?: string;
  netMarginPct?: number;
  equityEur?: number;
  debtEur?: number;
  financialYears: { year: number; currency: string; revenue?: number; netIncome?: number; ebitda?: number }[];
  estimate?: { revenueLowEur: number; revenueHighEur: number; netIncomeLowEur: number; netIncomeHighEur: number; basis: string };
  // people
  officers: { name: string; role: string; age?: number }[];
  oldestExecAge?: number;
  ownership?: string;
  webNote?: string;
  sources: string[];
}

export function extractFacts(nc: NormalizedCompany, now = new Date()): CompanyFacts {
  const fy = latestFinancial(nc);
  const profit = fy ? profitEur(fy) : undefined;
  const revenue = fy ? revenueEur(fy) : undefined;
  const officers = (nc.officers?.list ?? [])
    .filter((o) => o.active)
    .map((o) => ({ name: o.name, role: o.role, age: ageFromBirthYear(o.birthYear, now) }));
  const withAge = officers.filter((o) => o.age !== undefined) as { name: string; role: string; age: number }[];

  const emp = nc.employees?.value;
  const employeesText =
    emp?.count !== undefined
      ? `${emp.count} employees`
      : emp?.min !== undefined && emp?.max !== undefined
        ? `${emp.min}–${emp.max} employees (registry band)`
        : undefined;

  let ownership: string | undefined;
  const own = nc.ownership?.value;
  if (own?.ownedByNaturalPersons) ownership = "Owned by natural persons (registry-confirmed, owner-operated)";
  else if (own?.inGroup) ownership = `Part of a corporate group${own.parentName ? ` — parent: ${own.parentName}` : ""}`;
  else if (own?.inGroup === false) ownership = "Independent (not in a corporate group)";

  let webNote: string | undefined;
  if (nc.webSignal?.ok && nc.webSignal.copyrightYear) {
    const stale = now.getFullYear() - nc.webSignal.copyrightYear;
    webNote =
      stale >= 2
        ? `Website copyright stuck at ${nc.webSignal.copyrightYear} (${stale} years stale)`
        : `Website maintained (© ${nc.webSignal.copyrightYear})`;
  }

  const sources = [
    ...new Set(
      [nc.name.prov, nc.officers?.prov, nc.financials?.prov]
        .filter(Boolean)
        .map((p) => p!.source as string),
    ),
  ];

  return {
    name: nc.name.value,
    country: nc.country,
    countryLabel: countryName(nc.country),
    city: nc.address?.value.city,
    industry: nc.industry?.value.label ?? naceLabel(nc.industry?.value.code),
    industryCode: nc.industry?.value.code,
    legalForm: nc.legalForm?.value,
    ageYears: yearsSince(nc.incorporated?.value, now),
    incorporated: nc.incorporated?.value,
    employeesText,
    website: nc.website?.value,
    registryUrl: nc.registryUrl,
    status: nc.status?.value,
    latestYear: fy?.year,
    revenueEur: revenue,
    profitEur: profit?.value,
    profitBasis: profit?.basis,
    netMarginPct:
      profit && revenue && revenue > 0 ? Math.round((profit.value / revenue) * 1000) / 10 : undefined,
    equityEur: fy?.equity !== undefined ? toEur(fy.equity, fy.currency) : undefined,
    debtEur: fy?.debt !== undefined ? toEur(fy.debt, fy.currency) : undefined,
    financialYears: (nc.financials?.years ?? []).map((y) => ({
      year: y.year,
      currency: y.currency,
      revenue: y.revenue,
      netIncome: y.netIncome,
      ebitda: y.ebitda,
    })),
    estimate: estimateFinancials(nc),
    officers,
    oldestExecAge: withAge.length > 0 ? Math.max(...withAge.map((o) => o.age)) : undefined,
    ownership,
    webNote,
    sources,
  };
}

/**
 * Compact, prompt-safe view of a DealScoreResult: dimensions, DC, flags and
 * per-factor evidence lines — enough for grounded reasoning without dumping
 * the full evidence tree (AI charter: cite evidence, keep context tight).
 */
export function scoreForPrompt(score: DealScoreResult) {
  return {
    status: score.status,
    statusReason: score.statusReason,
    dealScore: score.dealScore,
    tier: score.tier,
    dataConfidence: score.dataConfidence,
    dimensions: score.dimensions.map((d) => ({
      id: d.id,
      label: d.label,
      score: d.score,
      confidence: d.confidence,
      lowCoverage: d.lowCoverage,
    })),
    flags: score.flags.map((f) => `${f.severity.toUpperCase()} ${f.id}: ${f.label} — ${f.detail}`),
    evidence: score.factors
      .slice()
      .sort((a, b) => b.contribution - a.contribution)
      .slice(0, 14)
      .map((f) => `${f.dimension.toUpperCase()} · ${f.label}: ${Math.round(f.score)}/100 — ${f.reason}`),
  };
}

export function factsForPrompt(facts: CompanyFacts, score?: DealScoreResult): string {
  return JSON.stringify({ facts, score: score ? scoreForPrompt(score) : undefined }, null, 1);
}
