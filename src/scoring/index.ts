import type {
  BuyBox,
  FinancialYear,
  NormalizedCompany,
  ScoreResult,
  ScoreSignal,
  SignalGroup,
} from "@/lib/types";
import { toEur } from "@/lib/fx";
import { ageFromBirthDate, clamp, yearsSince } from "@/lib/format";
import { estimateFinancials } from "./estimate";

/**
 * Deterministic, explainable scoring. Pure functions over
 * NormalizedCompany + BuyBox: no network, no DB, no AI.
 * Every signal carries human-readable evidence.
 */

export { estimateFinancials } from "./estimate";

const EXEC_ROLE_HINTS = [
  "daglig leder",
  "innehaver",
  "styrets leder",
  "gérant",
  "gerant",
  "président",
  "president",
  "directeur",
  "ceo",
  "managing director",
  "geschäftsführer",
  "owner",
  "chairman",
];

function isExecRole(role: string, roleCode?: string): boolean {
  if (roleCode && ["DAGL", "INNH", "LEDE", "DTPR", "DTSO"].includes(roleCode)) return true;
  const lower = role.toLowerCase();
  return EXEC_ROLE_HINTS.some((h) => lower.includes(h));
}

export function latestFinancial(company: NormalizedCompany): FinancialYear | undefined {
  const years = company.financials?.years;
  if (!years || years.length === 0) return undefined;
  return [...years].sort((a, b) => b.year - a.year)[0];
}

/** Profit basis in EUR: net income, or EBIT haircut when that's all we have. */
export function profitEur(fy: FinancialYear): { value: number; basis: string } | undefined {
  if (fy.netIncome !== undefined) {
    const eur = toEur(fy.netIncome, fy.currency);
    if (eur !== undefined) return { value: eur, basis: `net income ${fy.year}` };
  }
  if (fy.ebit !== undefined) {
    const eur = toEur(fy.ebit * 0.72, fy.currency);
    if (eur !== undefined) return { value: eur, basis: `~72% of EBIT ${fy.year} (tax-adjusted)` };
  }
  return undefined;
}

export function revenueEur(fy: FinancialYear): number | undefined {
  if (fy.revenue === undefined) return undefined;
  return toEur(fy.revenue, fy.currency);
}

/** 100 inside the band, decaying linearly to 0 at 3x outside it. */
function bandScore(value: number, min?: number, max?: number): number {
  if (min !== undefined && value < min) {
    if (min <= 0) return 0;
    return clamp(100 * (1 - (min - value) / (min * 2)), 0, 100);
  }
  if (max !== undefined && value > max) {
    if (max <= 0) return 0;
    return clamp(100 * (1 - (value - max) / (max * 2)), 0, 100);
  }
  return 100;
}

/** Overlap fraction of [lo, hi] with [min, max]. */
function overlapFraction(lo: number, hi: number, min?: number, max?: number): number {
  const bandLo = min ?? -Infinity;
  const bandHi = max ?? Infinity;
  const overlap = Math.min(hi, bandHi) - Math.max(lo, bandLo);
  const width = hi - lo;
  if (width <= 0) return overlap >= 0 ? 1 : 0;
  return clamp(overlap / width, 0, 1);
}

function fmtEur(n: number): string {
  if (Math.abs(n) >= 1_000_000) return `€${(n / 1_000_000).toFixed(1)}M`;
  if (Math.abs(n) >= 1_000) return `€${Math.round(n / 1_000)}k`;
  return `€${Math.round(n)}`;
}

function normalizeCode(code: string): string {
  return code.replace(/[^0-9A-Z]/gi, "").toUpperCase();
}

function groupScore(signals: ScoreSignal[], group: SignalGroup): number | undefined {
  const inGroup = signals.filter((s) => s.group === group);
  if (inGroup.length === 0) return undefined;
  const totalWeight = inGroup.reduce((a, s) => a + s.weight, 0);
  if (totalWeight === 0) return undefined;
  return inGroup.reduce((a, s) => a + s.score * s.weight, 0) / totalWeight;
}

export function computeScore(company: NormalizedCompany, buyBox: BuyBox, now = new Date()): ScoreResult {
  const signals: ScoreSignal[] = [];
  const add = (s: ScoreSignal) => signals.push(s);

  // ---------- FIT ----------
  const status = company.status?.value;
  if (status) {
    add({
      key: "status",
      group: "fit",
      label: "Registry status",
      score: status === "active" ? 100 : 0,
      weight: status === "active" ? 0.5 : 3,
      evidence: status === "active" ? "Registered as active" : "Registered as inactive/winding down",
    });
  }

  if (buyBox.countries.length > 0) {
    const match = buyBox.countries.includes(company.country);
    add({
      key: "country",
      group: "fit",
      label: "Geography",
      score: match ? 100 : 0,
      weight: 1,
      evidence: match
        ? `${company.country} is in your target geographies`
        : `${company.country} outside target geographies`,
    });
  }

  const industryCode = company.industry?.value.code;
  const industryLabel = company.industry?.value.label;
  if (buyBox.naceCodes.length > 0 || buyBox.keywords.length > 0) {
    const codeMatch =
      industryCode !== undefined &&
      buyBox.naceCodes.some((p) => normalizeCode(industryCode).startsWith(normalizeCode(p)));
    const haystack = [company.name.value, industryLabel, company.description?.value]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    const keywordHit = buyBox.keywords.find((k) => haystack.includes(k.toLowerCase()));
    if (codeMatch) {
      add({
        key: "industry",
        group: "fit",
        label: "Industry",
        score: 100,
        weight: 1.5,
        evidence: `NACE ${industryCode} matches buy-box${industryLabel ? ` (${industryLabel})` : ""}`,
      });
    } else if (keywordHit) {
      add({
        key: "industry",
        group: "fit",
        label: "Industry",
        score: 72,
        weight: 1.5,
        evidence: `Keyword match: "${keywordHit}"`,
      });
    } else if (industryCode || industryLabel) {
      add({
        key: "industry",
        group: "fit",
        label: "Industry",
        score: 15,
        weight: 1.5,
        evidence: `Registered industry ${industryCode ?? industryLabel} not in buy-box`,
      });
    }
  }

  const emp = company.employees?.value;
  if ((buyBox.employeesMin !== undefined || buyBox.employeesMax !== undefined) && emp) {
    if (emp.count !== undefined) {
      add({
        key: "employees",
        group: "fit",
        label: "Team size",
        score: bandScore(emp.count, buyBox.employeesMin, buyBox.employeesMax),
        weight: 1,
        evidence: `${emp.count} employees on record`,
      });
    } else if (emp.min !== undefined && emp.max !== undefined) {
      add({
        key: "employees",
        group: "fit",
        label: "Team size",
        score: Math.round(100 * overlapFraction(emp.min, emp.max, buyBox.employeesMin, buyBox.employeesMax)),
        weight: 1,
        evidence: `${emp.min}–${emp.max} employees (registry size band)`,
      });
    }
  }

  const fy = latestFinancial(company);
  const wantsProfit = buyBox.profitMinEur !== undefined || buyBox.profitMaxEur !== undefined;
  if (wantsProfit) {
    const actual = fy ? profitEur(fy) : undefined;
    if (actual) {
      add({
        key: "profit",
        group: "fit",
        label: "Profit band",
        score: bandScore(actual.value, buyBox.profitMinEur, buyBox.profitMaxEur),
        weight: 2,
        evidence: `${fmtEur(actual.value)} (${actual.basis}, filed accounts)`,
      });
    } else {
      const est = estimateFinancials(company);
      if (est) {
        const frac = overlapFraction(
          est.netIncomeLowEur,
          est.netIncomeHighEur,
          buyBox.profitMinEur,
          buyBox.profitMaxEur,
        );
        add({
          key: "profit",
          group: "fit",
          label: "Profit band (estimated)",
          score: Math.round(20 + 65 * frac),
          weight: 2,
          estimated: true,
          evidence: `Est. ${fmtEur(est.netIncomeLowEur)}–${fmtEur(est.netIncomeHighEur)} net (${est.basis})`,
        });
      }
    }
  }

  const wantsRevenue = buyBox.revenueMinEur !== undefined || buyBox.revenueMaxEur !== undefined;
  if (wantsRevenue) {
    const rev = fy ? revenueEur(fy) : undefined;
    if (rev !== undefined) {
      add({
        key: "revenue",
        group: "fit",
        label: "Revenue band",
        score: bandScore(rev, buyBox.revenueMinEur, buyBox.revenueMaxEur),
        weight: 1,
        evidence: `${fmtEur(rev)} revenue in ${fy?.year} accounts`,
      });
    } else {
      const est = estimateFinancials(company);
      if (est) {
        const frac = overlapFraction(est.revenueLowEur, est.revenueHighEur, buyBox.revenueMinEur, buyBox.revenueMaxEur);
        add({
          key: "revenue",
          group: "fit",
          label: "Revenue band (estimated)",
          score: Math.round(20 + 65 * frac),
          weight: 1,
          estimated: true,
          evidence: `Est. ${fmtEur(est.revenueLowEur)}–${fmtEur(est.revenueHighEur)} (${est.basis})`,
        });
      }
    }
  }

  const companyAge = yearsSince(company.incorporated?.value, now);
  if (buyBox.minCompanyAgeYears !== undefined && companyAge !== undefined) {
    add({
      key: "companyAge",
      group: "fit",
      label: "Company age",
      score: companyAge >= buyBox.minCompanyAgeYears ? 100 : clamp((companyAge / buyBox.minCompanyAgeYears) * 80, 0, 80),
      weight: 0.5,
      evidence: `Founded ~${companyAge} years ago`,
    });
  }

  // ---------- SELLABILITY ----------
  const officers = company.officers?.list.filter((o) => o.active) ?? [];
  const withAge = officers
    .map((o) => ({ o, age: ageFromBirthDate(o.birthDate, now) }))
    .filter((x): x is { o: (typeof officers)[number]; age: number } => x.age !== undefined);
  const execsWithAge = withAge.filter((x) => isExecRole(x.o.role, x.o.roleCode));
  const pool = execsWithAge.length > 0 ? execsWithAge : withAge;
  const ownerAgeMin = buyBox.ownerAgeMin ?? 55;

  if (pool.length > 0) {
    const oldest = pool.reduce((a, b) => (a.age >= b.age ? a : b));
    const delta = oldest.age - ownerAgeMin;
    const score = delta >= 0 ? clamp(68 + delta * 3.5, 68, 96) : clamp(64 + delta * 5, 12, 64);
    add({
      key: "ownerAge",
      group: "sellability",
      label: "Key-person age",
      score: Math.round(score),
      weight: 2,
      evidence: `${oldest.o.name} (${oldest.o.role}) is ~${oldest.age}${
        delta >= 0 ? ` — at/above your ${ownerAgeMin}+ succession threshold` : ""
      }`,
    });

    const youngest = withAge.reduce((a, b) => (a.age <= b.age ? a : b));
    const succScore = youngest.age >= 50 ? 88 : youngest.age >= 40 ? 55 : 25;
    add({
      key: "successors",
      group: "sellability",
      label: "Successor bench",
      score: succScore,
      weight: 1,
      evidence:
        youngest.age >= 50
          ? `No registered officer under 50 — no obvious family successor`
          : `Youngest registered officer is ~${youngest.age}`,
    });
  }

  const execCount = officers.filter((o) => isExecRole(o.role, o.roleCode)).length;
  if (officers.length > 0) {
    const score = execCount <= 1 ? 85 : execCount === 2 ? 60 : execCount <= 4 ? 45 : 32;
    add({
      key: "leadership",
      group: "sellability",
      label: "Decision concentration",
      score,
      weight: 0.75,
      evidence:
        execCount <= 1
          ? "Single key decision-maker registered"
          : `${execCount} executive-level officers registered`,
    });
  }

  if (companyAge !== undefined) {
    add({
      key: "maturity",
      group: "sellability",
      label: "Company maturity",
      score: companyAge >= 25 ? 90 : companyAge >= 15 ? 72 : companyAge >= 8 ? 50 : 30,
      weight: 0.75,
      evidence: `~${companyAge} years old${companyAge >= 20 ? " — likely founder approaching transition" : ""}`,
    });
  }

  const ownership = company.ownership?.value;
  if (ownership && (ownership.inGroup !== undefined || ownership.ownedByNaturalPersons !== undefined)) {
    let score = 70;
    let evidence = "Independent — not part of a corporate group";
    if (ownership.ownedByNaturalPersons) {
      score = 95;
      evidence = "Registry confirms ownership by natural persons (owner-operated)";
    } else if (ownership.inGroup) {
      score = 15;
      evidence = `Part of a corporate group${ownership.parentName ? ` (parent: ${ownership.parentName})` : ""}`;
    }
    add({
      key: "ownership",
      group: "sellability",
      label: "Ownership structure",
      score,
      weight: 1,
      evidence,
    });
  }

  const web = company.webSignal;
  if (web?.ok && web.copyrightYear !== undefined) {
    const staleYears = now.getFullYear() - web.copyrightYear;
    add({
      key: "webFreshness",
      group: "sellability",
      label: "Web presence",
      score: staleYears >= 3 ? 82 : staleYears >= 2 ? 60 : 40,
      weight: 0.5,
      evidence:
        staleYears >= 2
          ? `Website copyright stuck at ${web.copyrightYear} — low digital investment`
          : `Website maintained (© ${web.copyrightYear})`,
    });
  }

  // ---------- CONFIDENCE ----------
  const hasActualFinancials = fy !== undefined && (fy.netIncome !== undefined || fy.revenue !== undefined);
  add({
    key: "financialData",
    group: "confidence",
    label: "Financial data",
    score: hasActualFinancials ? 100 : estimateFinancials(company) ? 35 : 0,
    weight: 2,
    evidence: hasActualFinancials
      ? `Filed accounts through ${fy.year}`
      : estimateFinancials(company)
        ? "No filed accounts — benchmark estimate only"
        : "No financial data or estimate basis",
  });

  const officersAll = company.officers?.list ?? [];
  add({
    key: "officerData",
    group: "confidence",
    label: "Leadership data",
    score: withAge.length > 0 ? 100 : officersAll.length > 0 ? 65 : 0,
    weight: 1.5,
    evidence:
      withAge.length > 0
        ? `${officersAll.length} officers with birth dates on record`
        : officersAll.length > 0
          ? `${officersAll.length} officers (no birth dates)`
          : "No officer records yet",
  });

  add({
    key: "sizeData",
    group: "confidence",
    label: "Headcount data",
    score: emp?.count !== undefined ? 100 : emp ? 70 : 0,
    weight: 1,
    evidence:
      emp?.count !== undefined
        ? `Exact headcount registered (${emp.count})`
        : emp
          ? "Headcount as registry size band"
          : "No headcount on record",
  });

  add({
    key: "industryData",
    group: "confidence",
    label: "Industry classification",
    score: industryCode ? 100 : industryLabel ? 70 : 0,
    weight: 0.75,
    evidence: industryCode ? `Classified ${industryCode}` : industryLabel ?? "No classification",
  });

  const hasContact = Boolean(company.website?.value || company.email?.value || company.phone?.value);
  add({
    key: "contactData",
    group: "confidence",
    label: "Contact data",
    score: hasContact ? 100 : 0,
    weight: 0.5,
    evidence: hasContact ? "Website/email/phone available" : "No direct contact data",
  });

  const provDates = [
    company.name.prov.fetchedAt,
    company.officers?.prov.fetchedAt,
    company.financials?.prov.fetchedAt,
  ].filter((d): d is string => Boolean(d));
  const newest = provDates.sort().at(-1);
  const ageDays = newest ? (now.getTime() - new Date(newest).getTime()) / 86_400_000 : Infinity;
  add({
    key: "freshness",
    group: "confidence",
    label: "Data freshness",
    score: ageDays < 1 ? 100 : ageDays < 7 ? 85 : ageDays < 30 ? 65 : 40,
    weight: 0.75,
    evidence: newest ? `Last synced ${ageDays < 1 ? "today" : `${Math.round(ageDays)}d ago`}` : "Never synced",
  });

  // ---------- COMPOSITE ----------
  const fit = groupScore(signals, "fit") ?? 0;
  let sellability = groupScore(signals, "sellability");
  if (sellability === undefined) {
    sellability = 45;
    add({
      key: "noSuccessionData",
      group: "sellability",
      label: "Succession signals",
      score: 45,
      weight: 1,
      evidence: "No succession data yet — enrich officers/ownership to sharpen this score",
    });
  }
  const confidence = groupScore(signals, "confidence") ?? 0;

  const w = buyBox.weights;
  const totalW = w.fit + w.sellability + w.confidence;
  const composite =
    totalW > 0 ? (fit * w.fit + sellability * w.sellability + confidence * w.confidence) / totalW : 0;

  return {
    fit: Math.round(fit),
    sellability: Math.round(sellability),
    confidence: Math.round(confidence),
    composite: Math.round(composite),
    signals,
  };
}
