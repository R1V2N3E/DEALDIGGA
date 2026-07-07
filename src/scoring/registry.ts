import type {
  AvailabilityClass,
  BuyBox,
  DimensionId,
  FinancialEstimate,
  FinancialYear,
  NormalizedCompany,
  Officer,
  PillarId,
  Provenance,
  WebFact,
  WebFactKey,
} from "@/lib/types";
import { ageFromBirthYear, yearsSince } from "@/lib/format";
import { toEur } from "@/lib/fx";
import { piecewise, profitBandAnchors } from "./anchors";
import { ACCOUNTS_BASE, accountsFreshness, factorConfidence } from "./confidence";
import { estimateFinancials, benchmarkFor } from "./estimate";
import { resonanceForIndustry, resonanceStalenessPenalty, RESONANCE_PROFILE_ID } from "./resonance";
import {
  cyclicalityForIndustry,
  environmentalClassForIndustry,
  fdiClassForIndustry,
} from "./sector-classes";

/**
 * Signal registry (evaluation framework §2.5): ONE declaration per factor —
 * id, inputs, direction, weight, pillar, dimension, availability class and
 * red-flag rules. Factors whose inputs are not yet collected by any
 * connector declare themselves and return `undefined` (missing data):
 * the roll-up excludes them, renormalizes the remaining weights and feeds
 * the missing weight into DataConfidence (§1.2/§6.3) — missing data never
 * scores as bad, it scores as unknown.
 *
 * Fact ownership (§2.6) is enforced here: every underlying fact key is
 * consumed by exactly one factor (validated by `validateRegistry`).
 */

// ---------------------------------------------------------------- context

export interface SignalContext {
  nc: NormalizedCompany;
  buyBox: BuyBox;
  asOf: Date;
  /** Financial years sorted newest first. */
  years: FinancialYear[];
  latest?: FinancialYear;
  /** Latest profit basis in EUR (net income, or tax-adjusted EBIT). */
  profitEur?: { value: number; basis: string };
  revenueEur?: number;
  estimate?: FinancialEstimate;
  /** Active officers. */
  officers: Officer[];
  officersWithAge: { officer: Officer; age: number }[];
  execs: Officer[];
  execsWithAge: { officer: Officer; age: number }[];
  companyAgeYears?: number;
  /** Website-enrichment facts by key (P1-05). Empty map = site not scanned. */
  webFacts: Map<WebFactKey, WebFact>;
  /** Registry officer names were found on the company's own site (§6.1 corroboration). */
  officersCorroborated: boolean;
  /** Self-published founding year agrees (±1y) with the registry incorporation date. */
  foundingCorroborated: boolean;
}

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
  // German register roles (gds.rollenbezeichnung labels, P3-02b):
  // "geschäftsführend" covers Geschäftsführender Gesellschafter/Direktor,
  // which "geschäftsführer" does not substring-match; "persönlich haftender"
  // (nominative) deliberately excludes "Vertreter des persönlich haftenden
  // Gesellschafters".
  "geschäftsführend",
  "vorstand",
  "inhaber",
  "persönlich haftender",
  "geschäftsleiter",
  "owner",
  "chairman",
];

export function isExecRole(role: string, roleCode?: string): boolean {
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

export function buildContext(nc: NormalizedCompany, buyBox: BuyBox, asOf: Date): SignalContext {
  const years = [...(nc.financials?.years ?? [])].sort((a, b) => b.year - a.year);
  const latest = years[0];
  const officers = nc.officers?.list.filter((o) => o.active) ?? [];
  const withAge = officers
    .map((officer) => ({ officer, age: ageFromBirthYear(officer.birthYear, asOf) }))
    .filter((x): x is { officer: Officer; age: number } => x.age !== undefined);
  const execs = officers.filter((o) => isExecRole(o.role, o.roleCode));

  const webFacts = new Map<WebFactKey, WebFact>();
  for (const fact of nc.webFacts ?? []) webFacts.set(fact.key, fact);

  const corroboratedNames = parseJsonArray(webFacts.get("officers_corroborated")?.value);
  const foundingClaim = Number(webFacts.get("founding_year_claim")?.value);
  const incorporatedYear = nc.incorporated?.value ? Number(nc.incorporated.value.slice(0, 4)) : NaN;
  const foundingCorroborated =
    Number.isFinite(foundingClaim) &&
    Number.isFinite(incorporatedYear) &&
    Math.abs(foundingClaim - incorporatedYear) <= 1;

  return {
    nc,
    buyBox,
    asOf,
    years,
    latest,
    profitEur: latest ? profitEur(latest) : undefined,
    revenueEur: latest ? revenueEur(latest) : undefined,
    estimate: estimateFinancials(nc),
    officers,
    officersWithAge: withAge,
    execs,
    execsWithAge: withAge.filter((x) => isExecRole(x.officer.role, x.officer.roleCode)),
    companyAgeYears: yearsSince(nc.incorporated?.value, asOf),
    webFacts,
    officersCorroborated: corroboratedNames.length > 0,
    foundingCorroborated,
  };
}

function parseJsonArray(raw: string | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------- declarations

/** Cap raised by a factor: clamps its pillar or dimension (§2.4). */
export interface CapSpec {
  scope: "pillar" | "dimension";
  max: number;
  flagId: string;
  label: string;
  detail: string;
}

export interface WarnSpec {
  flagId: string;
  label: string;
  detail: string;
}

export interface SignalOutcome {
  inputs: Record<string, unknown>;
  value?: number | string;
  score: number;
  /** Per-factor confidence c ∈ [0,1] (§6.1). */
  confidence: number;
  reason: string;
  provenance: Provenance[];
  caps?: CapSpec[];
  warns?: WarnSpec[];
  estimated?: boolean;
  interval?: [number, number];
  estimationMethod?: string;
}

export interface SignalDecl {
  id: string;
  dimension: DimensionId;
  pillar: PillarId;
  label: string;
  /** Weight within the pillar (CP factors: within the dimension). */
  weight: number;
  direction: "up" | "down" | "band" | "ladder";
  availability: AvailabilityClass;
  /** Documented input paths on NormalizedCompany / BuyBox. */
  inputs: string[];
  /**
   * Underlying fact keys this factor owns (§2.6). Exactly one factor may
   * own a fact key — validated by validateRegistry().
   */
  facts: string[];
  /** Returns undefined when required inputs are missing (never scores 0). */
  compute: (ctx: SignalContext) => SignalOutcome | undefined;
}

/** Declared but not yet collectible input — factor stays in the registry. */
const notYetCollected = () => undefined;

const fmtEur = (n: number): string => {
  if (Math.abs(n) >= 1_000_000) return `€${(n / 1_000_000).toFixed(1)}M`;
  if (Math.abs(n) >= 1_000) return `€${Math.round(n / 1_000)}k`;
  return `€${Math.round(n)}`;
};

// -------------------------------------------------- web-fact helpers (P1-05)

/** Company-website evidence: positive keyword findings (§6.1 "single weak web signal"). */
const WEB_PRESENCE_BASE = 0.45;
/**
 * Absence findings ("we crawled and found nothing") are weaker than presence:
 * a ≤6-page crawl can miss what a site buries. Observed absence is still an
 * observation — never confused with not-yet-scanned (which stays missing).
 */
const WEB_ABSENCE_BASE = 0.3;

function webProv(fact: WebFact): Provenance {
  return {
    source: "websignal",
    ref: fact.evidence[0]?.url ?? "",
    fetchedAt: fact.fetchedAt,
    method: "deterministic",
  };
}

function webConfidence(
  ctx: SignalContext,
  fact: WebFact,
  opts: { absence?: boolean; corroboratingSources?: number } = {},
): number {
  return factorConfidence({
    prov: webProv(fact),
    factType: "web",
    asOf: ctx.asOf,
    baseOverride: opts.absence ? WEB_ABSENCE_BASE : WEB_PRESENCE_BASE,
    method: "deterministic",
    corroboratingSources: opts.corroboratingSources,
  });
}

/** First evidence snippet, shortened for factor reasons. */
function gist(fact: WebFact, max = 110): string {
  const s = fact.evidence[0]?.snippet ?? "";
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/** Latest financial year carrying a given filed ratio field. */
function latestWithRatio(ctx: SignalContext, field: keyof FinancialYear): FinancialYear | undefined {
  return ctx.years.find((y) => y[field] !== undefined);
}

// ------------------------------------------------ AQ · financial quality

const aqFin: SignalDecl[] = [
  {
    id: "aq.fin.profit_level",
    dimension: "aq",
    pillar: "aq.fin",
    label: "Profit vs thesis band",
    weight: 0.18,
    direction: "band",
    availability: "A/B",
    inputs: ["financials.netIncome|ebit", "employees+industry (estimation ladder)", "buyBox.profitMin/MaxEur"],
    facts: ["financial.profit_level"],
    compute(ctx) {
      const { profitMinEur: min, profitMaxEur: max } = ctx.buyBox;
      if (min === undefined && max === undefined) return undefined;
      const anchors = profitBandAnchors(min, max);
      if (ctx.profitEur && ctx.nc.financials) {
        const v = ctx.profitEur.value;
        return {
          inputs: { profitEur: Math.round(v), basis: ctx.profitEur.basis, bandEur: [min ?? null, max ?? null] },
          value: Math.round(v),
          score: Math.round(piecewise(v, anchors)),
          confidence: factorConfidence({
            prov: ctx.nc.financials.prov,
            factType: "accounts",
            asOf: ctx.asOf,
            baseOverride: ACCOUNTS_BASE,
            freshnessOverride: accountsFreshness(ctx.latest?.year, ctx.asOf),
          }),
          reason: `${fmtEur(v)} (${ctx.profitEur.basis}, filed accounts) vs thesis band ${min !== undefined ? fmtEur(min) : "—"}–${max !== undefined ? fmtEur(max) : "—"}`,
          provenance: [ctx.nc.financials.prov],
        };
      }
      if (ctx.estimate) {
        const lo = ctx.estimate.netIncomeLowEur;
        const hi = ctx.estimate.netIncomeHighEur;
        const mid = (lo + hi) / 2;
        const provs = [ctx.nc.employees?.prov, ctx.nc.industry?.prov].filter(
          (p): p is Provenance => p !== undefined,
        );
        return {
          inputs: { estimateLowEur: Math.round(lo), estimateHighEur: Math.round(hi), basis: ctx.estimate.basis, bandEur: [min ?? null, max ?? null] },
          value: Math.round(mid),
          score: Math.round(piecewise(mid, anchors)),
          confidence: factorConfidence({
            prov: ctx.nc.employees?.prov,
            factType: "registry",
            asOf: ctx.asOf,
            baseOverride: 0.3, // estimation ladder rung 3 (§3.1.1)
            method: "model_inference",
          }),
          reason: `Est. ${fmtEur(lo)}–${fmtEur(hi)} profit (${ctx.estimate.basis}); scored at the ${fmtEur(mid)} point estimate`,
          provenance: provs,
          estimated: true,
          interval: [Math.round(lo), Math.round(hi)],
          estimationMethod: "headcount × sector benchmarks (estimation ladder rung 3)",
        };
      }
      return undefined;
    },
  },
  {
    id: "aq.fin.profit_trend",
    dimension: "aq",
    pillar: "aq.fin",
    label: "Profit trend",
    weight: 0.12,
    direction: "up",
    availability: "A",
    inputs: ["financials multi-year series (netIncome, fallback revenue)"],
    facts: ["financial.trend"], // owned here — CP stagnation uses headcount, never P&L (§2.6)
    compute(ctx) {
      if (!ctx.nc.financials) return undefined;
      const asc = [...ctx.years].sort((a, b) => a.year - b.year);
      const pick = (field: "netIncome" | "revenue") =>
        asc.filter((y) => y[field] !== undefined && toEur(y[field] as number, y.currency) !== undefined);
      let series = pick("netIncome");
      let basis: "netIncome" | "revenue" = "netIncome";
      if (series.length < 2) {
        series = pick("revenue");
        basis = "revenue";
      }
      if (series.length < 2) return undefined;
      const values = series.map((y) => toEur(y[basis] as number, y.currency) as number);
      const first = values[0];
      const last = values[values.length - 1];
      const nYears = series[series.length - 1].year - series[0].year || 1;

      let cagr: number | undefined;
      let score: number;
      if (first > 0 && last > 0) {
        cagr = Math.pow(last / first, 1 / nYears) - 1;
        score = Math.round(piecewise(cagr * 100, [[-15, 0], [-5, 30], [0, 55], [5, 78], [10, 100]]));
      } else if (last <= 0) {
        score = 12;
      } else {
        score = 62; // recovering from a loss year
      }

      const caps: CapSpec[] = [];
      const deltas = values.slice(1).map((v, i) => v - values[i]);
      if (deltas.length >= 2 && deltas.slice(-2).every((d) => d < 0)) {
        caps.push({
          scope: "dimension",
          max: 60,
          flagId: "cap.aq.profit_trend_decline",
          label: "Two consecutive declining years",
          detail: `${basis === "netIncome" ? "Profit" : "Revenue"} declined in the last two filed years — AcquisitionQuality capped at 60 (framework §3.1.2)`,
        });
      }

      return {
        inputs: { series: series.map((y) => ({ year: y.year, [basis]: y[basis] })), basis, years: nYears },
        value: cagr !== undefined ? `${(cagr * 100).toFixed(1)}%/y` : "loss-making",
        score,
        confidence: factorConfidence({
          prov: ctx.nc.financials.prov,
          factType: "accounts",
          asOf: ctx.asOf,
          baseOverride: ACCOUNTS_BASE,
          freshnessOverride: accountsFreshness(ctx.latest?.year, ctx.asOf),
        }),
        reason:
          cagr !== undefined
            ? `${basis === "netIncome" ? "Profit" : "Revenue (no multi-year profit)"} trajectory ${(cagr * 100).toFixed(1)}%/y over ${nYears}y of filings`
            : "Latest filed year is loss-making",
        provenance: [ctx.nc.financials.prov],
        caps,
      };
    },
  },
  {
    id: "aq.fin.margin_vs_peers",
    dimension: "aq",
    pillar: "aq.fin",
    label: "Margin vs sector",
    weight: 0.12,
    direction: "up",
    availability: "A",
    inputs: ["financials.netIncome+revenue", "sector margin benchmarks (Destatis-style fallback)"],
    facts: ["financial.margin_vs_peers"], // doubles as realized pricing power — not re-scored in SO (§2.6)
    compute(ctx) {
      if (!ctx.nc.financials || !ctx.profitEur || ctx.revenueEur === undefined || ctx.revenueEur <= 0)
        return undefined;
      const margin = ctx.profitEur.value / ctx.revenueEur;
      const bench = benchmarkFor(ctx.nc.industry?.value.code);
      const mid = (bench.netMarginLow + bench.netMarginHigh) / 2;
      const score = Math.round(
        piecewise(margin, [
          [bench.netMarginLow * 0.5, 15],
          [bench.netMarginLow, 30],
          [mid, 50],
          [bench.netMarginHigh, 75],
          [bench.netMarginHigh * 1.5, 92],
        ]),
      );
      const warns: WarnSpec[] =
        margin < bench.netMarginLow * 0.5
          ? [
              {
                flagId: "warn.aq.margin_disadvantaged",
                label: "Structurally disadvantaged margin",
                detail: `Net margin ${(margin * 100).toFixed(1)}% is far below the sector band ${(bench.netMarginLow * 100).toFixed(0)}–${(bench.netMarginHigh * 100).toFixed(0)}%`,
              },
            ]
          : [];
      return {
        inputs: {
          marginPct: Math.round(margin * 1000) / 10,
          sectorBandPct: [bench.netMarginLow * 100, bench.netMarginHigh * 100],
          division: bench.division ?? null,
        },
        value: `${(margin * 100).toFixed(1)}%`,
        score,
        confidence: factorConfidence({
          prov: ctx.nc.financials.prov,
          factType: "accounts",
          asOf: ctx.asOf,
          baseOverride: 0.5, // benchmark cohort is coarse sector data, not a filings-built cohort
          method: "deterministic",
          freshnessOverride: accountsFreshness(ctx.latest?.year, ctx.asOf),
        }),
        reason: `Net margin ${(margin * 100).toFixed(1)}% vs sector benchmark band ${(bench.netMarginLow * 100).toFixed(0)}–${(bench.netMarginHigh * 100).toFixed(0)}%`,
        provenance: [ctx.nc.financials.prov],
        warns,
      };
    },
  },
  {
    id: "aq.fin.revenue_quality",
    dimension: "aq",
    pillar: "aq.fin",
    label: "Recurring-revenue share",
    weight: 0.12,
    direction: "ladder",
    availability: "B",
    inputs: ["webFacts.revenue_model (deterministic website classification)"],
    facts: ["web.revenue_model"],
    compute(ctx) {
      const fact = ctx.webFacts.get("revenue_model");
      if (!fact) return undefined;
      const cls = fact.value;
      // Qualitative ladder: contracts/rental visible ≠ measured recurring share,
      // so the top rung stays well below the framework's "mostly recurring" 85.
      const score = cls === "aftermarket" ? 65 : cls === "mixed" ? 50 : 35;
      const readout =
        cls === "aftermarket"
          ? "service/maintenance contracts or rental offers on the company site"
          : cls === "mixed"
            ? "mixed product + service offering, no explicit contract evidence"
            : "project/services language only — transactional revenue profile";
      return {
        inputs: { classification: cls, evidencePages: fact.evidence.map((e) => e.url) },
        value: cls,
        score,
        confidence: webConfidence(ctx, fact),
        reason: `Website classification: ${readout} ("${gist(fact, 80)}")`,
        provenance: [webProv(fact)],
      };
    },
  },
  {
    id: "aq.fin.cash_conversion",
    dimension: "aq",
    pillar: "aq.fin",
    label: "Cash conversion",
    weight: 0.08,
    direction: "up",
    availability: "A/B",
    inputs: ["financials.cafPctRevenue|receivableDays (filed INPI/BCE ratios)"],
    facts: ["financial.cash_conversion"],
    compute(ctx) {
      if (!ctx.nc.financials) return undefined;
      const caf = latestWithRatio(ctx, "cafPctRevenue");
      const dso = latestWithRatio(ctx, "receivableDays");
      const conf = (fy: FinancialYear) =>
        factorConfidence({
          prov: ctx.nc.financials!.prov,
          factType: "accounts",
          asOf: ctx.asOf,
          baseOverride: ACCOUNTS_BASE,
          freshnessOverride: accountsFreshness(fy.year, ctx.asOf),
        });
      if (caf?.cafPctRevenue !== undefined) {
        const v = caf.cafPctRevenue;
        return {
          inputs: { cafPctRevenue: v, year: caf.year, receivableDays: caf.receivableDays ?? null },
          value: `CAF ${v.toFixed(1)}% of revenue`,
          score: Math.round(piecewise(v, [[0, 10], [3, 32], [6, 55], [10, 80], [15, 95]])),
          confidence: conf(caf),
          reason: `Filed cash flow (CAF) is ${v.toFixed(1)}% of revenue (${caf.year} ratio filing)`,
          provenance: [ctx.nc.financials.prov],
        };
      }
      if (dso?.receivableDays !== undefined) {
        const v = dso.receivableDays;
        return {
          inputs: { receivableDays: v, year: dso.year },
          value: `${Math.round(v)} DSO days`,
          score: Math.round(piecewise(v, [[15, 88], [35, 72], [50, 55], [75, 35], [100, 18], [130, 8]])),
          confidence: conf(dso),
          reason: `Customers pay in ~${Math.round(v)} days (${dso.year} filed receivable-days ratio)`,
          provenance: [ctx.nc.financials.prov],
        };
      }
      return undefined;
    },
  },
  {
    id: "aq.fin.working_capital",
    dimension: "aq",
    pillar: "aq.fin",
    label: "Working-capital intensity",
    weight: 0.08,
    direction: "down",
    availability: "A",
    inputs: ["financials.bfrPctRevenue (filed INPI/BCE ratio)"],
    facts: ["financial.working_capital"],
    compute(ctx) {
      if (!ctx.nc.financials) return undefined;
      const fy = latestWithRatio(ctx, "bfrPctRevenue");
      if (!fy || fy.bfrPctRevenue === undefined) return undefined;
      const v = fy.bfrPctRevenue;
      const score = Math.round(piecewise(v, [[-5, 92], [5, 82], [15, 62], [25, 42], [40, 20], [60, 8]]));
      const warns: WarnSpec[] =
        v >= 40
          ? [
              {
                flagId: "warn.aq.working_capital_heavy",
                label: "Working capital above 40% of revenue",
                detail: `Filed BFR is ${v.toFixed(0)}% of revenue (${fy.year}) — every euro of growth ties up significant cash`,
              },
            ]
          : [];
      return {
        inputs: { bfrPctRevenue: v, year: fy.year, inventoryDays: fy.inventoryDays ?? null, payableDays: fy.payableDays ?? null },
        value: `BFR ${v.toFixed(0)}% of revenue`,
        score,
        confidence: factorConfidence({
          prov: ctx.nc.financials.prov,
          factType: "accounts",
          asOf: ctx.asOf,
          baseOverride: ACCOUNTS_BASE,
          freshnessOverride: accountsFreshness(fy.year, ctx.asOf),
        }),
        reason: `Filed working capital (BFR) is ${v.toFixed(0)}% of revenue (${fy.year} ratio filing)`,
        provenance: [ctx.nc.financials.prov],
        warns,
      };
    },
  },
  {
    id: "aq.fin.capex_intensity",
    dimension: "aq",
    pillar: "aq.fin",
    label: "Capex burden & asset age",
    weight: 0.08,
    direction: "ladder",
    availability: "A",
    inputs: ["Anlagenspiegel from accounts notes (not yet collected)"],
    facts: ["financial.capex"],
    compute: notYetCollected,
  },
  {
    id: "aq.fin.customer_concentration",
    dimension: "aq",
    pillar: "aq.fin",
    label: "Customer concentration",
    weight: 0.1,
    direction: "down",
    availability: "B",
    inputs: ["reference-customer inference (not yet collected)"],
    facts: ["web.customer_concentration"],
    compute: notYetCollected,
  },
  {
    id: "aq.fin.supplier_dependency",
    dimension: "aq",
    pillar: "aq.fin",
    label: "Supplier dependency",
    weight: 0.05,
    direction: "down",
    availability: "B",
    inputs: ["single-source exposure inference (not yet collected)"],
    facts: ["web.supplier_dependency"],
    compute: notYetCollected,
  },
  {
    id: "aq.fin.leverage_liabilities",
    dimension: "aq",
    pillar: "aq.fin",
    label: "Leverage & liabilities",
    weight: 0.07,
    direction: "up",
    availability: "A",
    inputs: ["financials.equity/totalAssets|equityRatioPct", "pensions (not yet collected)"],
    facts: ["financial.balance_sheet_strength"],
    compute(ctx) {
      if (!ctx.nc.financials) return undefined;
      let fy = ctx.latest;
      let ratio: number | undefined;
      if (fy && fy.equity !== undefined && fy.totalAssets !== undefined && fy.totalAssets > 0) {
        ratio = fy.equity / fy.totalAssets;
      } else {
        // Filed equity-ratio (autonomie financière) from the INPI/BCE ratio dataset.
        const withRatio = latestWithRatio(ctx, "equityRatioPct");
        if (withRatio?.equityRatioPct !== undefined) {
          fy = withRatio;
          ratio = withRatio.equityRatioPct / 100;
        }
      }
      if (fy === undefined || ratio === undefined) return undefined;
      const score =
        ratio < 0
          ? 5
          : Math.round(piecewise(ratio, [[0.05, 8], [0.15, 18], [0.25, 50], [0.45, 90], [0.6, 95]]));
      const warns: WarnSpec[] =
        ratio < 0.15
          ? [
              {
                flagId: "warn.aq.thin_equity",
                label: ratio < 0 ? "Negative equity" : "Equity ratio below 15%",
                detail: `Equity ratio ${(ratio * 100).toFixed(1)}% in ${fy.year} accounts — thin buffer; pension provisions not yet visible`,
              },
            ]
          : [];
      return {
        inputs: {
          equity: fy.equity ?? null,
          totalAssets: fy.totalAssets ?? null,
          equityRatioPct: fy.equityRatioPct ?? null,
          year: fy.year,
        },
        value: `${(ratio * 100).toFixed(1)}%`,
        score,
        confidence: factorConfidence({
          prov: ctx.nc.financials.prov,
          factType: "accounts",
          asOf: ctx.asOf,
          baseOverride: ACCOUNTS_BASE,
          freshnessOverride: accountsFreshness(fy.year, ctx.asOf),
        }),
        reason: `Equity ratio ${(ratio * 100).toFixed(1)}% (${fy.year} ${fy.equityRatioPct !== undefined && fy.equity === undefined ? "filed ratio dataset" : "balance sheet"}); pensions/shareholder loans not visible pre-contact`,
        provenance: [ctx.nc.financials.prov],
        warns,
      };
    },
  },
];

// ------------------------------------------------ AQ · durability (webscan-fed, P1-05)

const aqDur: SignalDecl[] = [
  {
    id: "aq.dur.switching_costs",
    dimension: "aq",
    pillar: "aq.dur",
    label: "Switching costs",
    weight: 0.4,
    direction: "ladder",
    availability: "B",
    inputs: ["webFacts.qualification_barriers (design-in/approved-supplier statements)"],
    facts: ["web.switching_costs"],
    compute(ctx) {
      const fact = ctx.webFacts.get("qualification_barriers");
      if (!fact) return undefined;
      const found = fact.value === "qualified_into_customers";
      return {
        inputs: { classification: fact.value, evidencePages: fact.evidence.map((e) => e.url) },
        value: found ? "qualification barriers claimed" : "none found on site",
        score: found ? 72 : 38,
        confidence: webConfidence(ctx, fact, { absence: !found }),
        reason: found
          ? `Site claims customer qualification / design-in barriers ("${gist(fact, 80)}") — replacing the supplier costs the customer real money`
          : "Crawled pages show no qualification, approval or design-in statements — switching-cost evidence absent",
        provenance: [webProv(fact)],
      };
    },
  },
  {
    id: "aq.dur.installed_base",
    dimension: "aq",
    pillar: "aq.dur",
    label: "Installed base / aftermarket",
    weight: 0.35,
    direction: "ladder",
    availability: "B",
    inputs: ["webFacts.installed_base (spares/service-network/base claims)"],
    facts: ["web.installed_base"],
    compute(ctx) {
      const fact = ctx.webFacts.get("installed_base");
      if (!fact) return undefined;
      const cls = fact.value;
      const score = cls === "claimed_base" ? 75 : cls === "aftermarket_presence" ? 62 : 35;
      return {
        inputs: { classification: cls, evidencePages: fact.evidence.map((e) => e.url) },
        value: cls.replace(/_/g, " "),
        score,
        confidence: webConfidence(ctx, fact, { absence: cls === "none_found" }),
        reason:
          cls === "claimed_base"
            ? `Site claims an installed machine/system base ("${gist(fact, 80)}") — self-published, demands verification`
            : cls === "aftermarket_presence"
              ? `Spare-parts / service-network offering on the site ("${gist(fact, 80)}") — captive aftermarket demand`
              : "No spare-parts, service-network or installed-base references on the crawled pages",
        provenance: [webProv(fact)],
      };
    },
  },
  {
    id: "aq.dur.contract_visibility",
    dimension: "aq",
    pillar: "aq.dur",
    label: "Contract visibility",
    weight: 0.25,
    direction: "ladder",
    availability: "B",
    inputs: ["webFacts.contract_visibility (framework agreements/tenders/partnerships)"],
    facts: ["web.contract_visibility"],
    compute(ctx) {
      const fact = ctx.webFacts.get("contract_visibility");
      if (!fact) return undefined;
      const cls = fact.value;
      const score = cls === "multi_year_evidence" ? 75 : cls === "partnerships_claimed" ? 55 : 35;
      return {
        inputs: { classification: cls, evidencePages: fact.evidence.map((e) => e.url) },
        value: cls.replace(/_/g, " "),
        score,
        confidence: webConfidence(ctx, fact, { absence: cls === "none_found" }),
        reason:
          cls === "multi_year_evidence"
            ? `Framework/multi-year agreement references on the site ("${gist(fact, 80)}")`
            : cls === "partnerships_claimed"
              ? `Official partner/dealer relationships claimed ("${gist(fact, 80)}") — some order-book stickiness`
              : "No framework agreements, awarded tenders or partnerships visible on the crawled pages",
        provenance: [webProv(fact)],
      };
    },
  },
];

// ------------------------------------------------ AQ · market

const aqMkt: SignalDecl[] = [
  {
    id: "aq.mkt.size_headroom",
    dimension: "aq",
    pillar: "aq.mkt",
    label: "Niche TAM headroom",
    weight: 0.2,
    direction: "up",
    availability: "B",
    inputs: ["sector TAM estimates (not yet collected)"],
    facts: ["sector.tam"],
    compute: notYetCollected,
  },
  {
    id: "aq.mkt.growth",
    dimension: "aq",
    pillar: "aq.mkt",
    label: "Sector growth",
    weight: 0.25,
    direction: "up",
    availability: "B",
    inputs: ["niche CAGR data (not yet collected)"],
    facts: ["sector.growth"],
    compute: notYetCollected,
  },
  {
    id: "aq.mkt.fragmentation",
    dimension: "aq",
    pillar: "aq.mkt",
    label: "Roll-up potential",
    weight: 0.2,
    direction: "up",
    // Framework declares A (registry-derived counts); our derivation is a
    // capped-ingest SAMPLE of the registry, so the honest label is A/B and
    // the confidence base is the derived class (0.5), not a registry base.
    availability: "A/B",
    inputs: ["cohort (derived NACE-division × country counts over ingested rows)"],
    facts: ["sector.fragmentation"],
    compute(ctx) {
      const cohort = ctx.nc.cohort;
      if (!cohort) return undefined;
      const s = cohort.value;
      // Fewer than 5 observed members can't establish a meaningful lower
      // bound — stay unknown rather than claim concentration (sample bias).
      if (s.observedCount < 5) return undefined;
      // Observed counts are a LOWER BOUND on the true cohort (ingest is
      // capped per scan). Conservative mapping: score the smallest true
      // cohort consistent with the observation, anchored to the §3 rungs
      // (50–200 similar targets → 70, >200 → 90); never assert oligopoly.
      const score = Math.round(
        piecewise(s.observedCount, [[5, 35], [10, 45], [20, 55], [40, 65], [50, 70], [200, 90]]),
      );
      return {
        inputs: {
          cohortKey: s.cohortKey,
          observedCount: s.observedCount,
          smallPeerCount: s.smallPeerCount,
          medianEmployees: s.medianEmployees ?? null,
          computedAt: s.computedAt,
          basis:
            "count of ingested active companies sharing the NACE division and country (per-scan ingest is capped, so this is an observed lower bound, not a market census)",
        },
        value: s.observedCount,
        score,
        confidence: factorConfidence({
          prov: cohort.prov,
          factType: "registry",
          asOf: ctx.asOf,
          method: "deterministic",
        }),
        reason: `≥${s.observedCount} active peers already ingested in ${s.cohortKey} (${s.smallPeerCount} at ≤50 employees${
          s.medianEmployees !== undefined ? `, median ~${s.medianEmployees} employees` : ""
        }) — fragmented SME cohort by observed lower bound; true cohort is at least this large`,
        provenance: [cohort.prov],
      };
    },
  },
  {
    id: "aq.mkt.cyclicality",
    dimension: "aq",
    pillar: "aq.mkt",
    label: "End-market cyclicality",
    weight: 0.2,
    direction: "ladder",
    availability: "B",
    inputs: ["industry.code → curated end-market beta map"],
    facts: ["industry.cyclicality_class"],
    compute(ctx) {
      const code = ctx.nc.industry?.value.code;
      if (!code || !ctx.nc.industry) return undefined;
      const cls = cyclicalityForIndustry(code);
      const score = cls === "stable" ? 82 : cls === "balanced" ? 60 : cls === "automotive_ice" ? 22 : 30;
      const caps: CapSpec[] =
        cls === "automotive_ice"
          ? [
              {
                scope: "pillar",
                max: 50,
                flagId: "cap.aq.mkt_automotive_ice",
                label: "Automotive-ICE exposure",
                detail: "Sector classification indicates automotive-ICE end-market exposure — market pillar capped at 50 (framework §3.3)",
              },
            ]
          : [];
      return {
        inputs: { industryCode: code, cyclicalityClass: cls },
        value: cls,
        score,
        confidence: factorConfidence({
          prov: ctx.nc.industry.prov,
          factType: "registry",
          asOf: ctx.asOf,
          baseOverride: 0.45, // sector base-rate classification, no end-market mix evidence yet
          method: "deterministic",
        }),
        reason: `NACE ${code} maps to a ${cls === "automotive_ice" ? "automotive-ICE (cyclical)" : cls} end-market profile`,
        provenance: [ctx.nc.industry.prov],
        caps,
      };
    },
  },
  {
    id: "aq.mkt.regulatory_exposure",
    dimension: "aq",
    pillar: "aq.mkt",
    label: "Net regulatory position",
    weight: 0.15,
    direction: "ladder",
    availability: "B",
    inputs: ["regulation-as-moat vs cost mapping (not yet collected)"],
    facts: ["sector.regulatory_position"],
    compute: notYetCollected,
  },
];

// ------------------------------------------------ AQ · operations & transferability

const aqOps: SignalDecl[] = [
  {
    id: "aq.ops.owner_dependency",
    dimension: "aq",
    pillar: "aq.ops",
    label: "Owner dependency",
    weight: 0.3,
    direction: "ladder",
    availability: "A/B",
    inputs: ["officers role structure (registry)"],
    facts: ["officer.role_structure"], // role structure, NOT age (§2.6)
    compute(ctx) {
      if (!ctx.nc.officers || ctx.officers.length === 0) return undefined;
      const execCount = ctx.execs.length;
      const others = ctx.officers.length - execCount;
      let score: number;
      let rung: string;
      if (execCount >= 2 && others >= 1) {
        score = 85;
        rung = "distributed leadership (multiple executives + board)";
      } else if (execCount >= 2) {
        score = 70;
        rung = "co-led (two executive officers)";
      } else if (execCount === 1 && others >= 2) {
        score = 60;
        rung = "owner-led with registered deputies";
      } else if (execCount === 1 && others === 1) {
        score = 45;
        rung = "owner-led, one other registered officer";
      } else {
        score = 35;
        rung = "single registered decision-maker";
      }
      return {
        inputs: { executiveOfficers: execCount, otherOfficers: others, corroboratedOnSite: ctx.officersCorroborated },
        value: rung,
        score,
        confidence: factorConfidence({
          prov: ctx.nc.officers.prov,
          factType: "registry",
          asOf: ctx.asOf,
          method: "deterministic",
          corroboratingSources: ctx.officersCorroborated ? 1 : 0,
        }),
        reason: `Registry shows ${rung} (${execCount} executive, ${others} other active officers${ctx.officersCorroborated ? "; leadership corroborated on the company site" : ""}); inventor/contact concentration not yet visible`,
        provenance: [ctx.nc.officers.prov],
      };
    },
  },
  {
    id: "aq.ops.management_depth",
    dimension: "aq",
    pillar: "aq.ops",
    label: "Management depth",
    weight: 0.25,
    direction: "up",
    availability: "A/B",
    inputs: ["officers bench beyond the lead executive (registry)"],
    facts: ["officer.bench_depth"],
    compute(ctx) {
      if (!ctx.nc.officers || ctx.officers.length === 0) return undefined;
      const bench = Math.max(0, ctx.officers.length - 1);
      const score = bench >= 2 ? 80 : bench === 1 ? 55 : 25;
      return {
        inputs: { activeOfficers: ctx.officers.length, benchBeyondLead: bench },
        value: bench,
        score,
        confidence: factorConfidence({
          prov: ctx.nc.officers.prov,
          factType: "registry",
          asOf: ctx.asOf,
          method: "deterministic",
        }),
        reason:
          bench >= 2
            ? `${bench} registered officers beside the lead executive — a visible second tier`
            : bench === 1
              ? "One registered officer beside the lead executive"
              : "No second tier visible in the registry",
        provenance: [ctx.nc.officers.prov],
      };
    },
  },
  {
    id: "aq.ops.workforce_resilience",
    dimension: "aq",
    pillar: "aq.ops",
    label: "Workforce resilience",
    weight: 0.25,
    direction: "ladder",
    availability: "B",
    inputs: ["webFacts.hiring (apprenticeships + open positions)"],
    facts: ["web.workforce"],
    compute(ctx) {
      const fact = ctx.webFacts.get("hiring");
      if (!fact) return undefined;
      const cls = fact.value;
      const score = cls === "apprenticeship_and_hiring" ? 78 : cls === "hiring_active" ? 60 : 40;
      return {
        inputs: { classification: cls, evidencePages: fact.evidence.map((e) => e.url) },
        value: cls.replace(/_/g, " "),
        score,
        confidence: webConfidence(ctx, fact, { absence: cls === "none_found" }),
        reason:
          cls === "apprenticeship_and_hiring"
            ? `Company trains apprentices AND advertises open roles ("${gist(fact, 80)}") — it can attract and grow people`
            : cls === "hiring_active"
              ? `Hiring or apprenticeship activity visible ("${gist(fact, 80)}")`
              : "No open positions or apprenticeship programs visible on the crawled pages — aging-workforce risk unassessable",
        provenance: [webProv(fact)],
      };
    },
  },
  {
    id: "aq.ops.digital_maturity",
    dimension: "aq",
    pillar: "aq.ops",
    label: "Digital maturity",
    weight: 0.2,
    direction: "ladder",
    availability: "B",
    inputs: ["webFacts.digital_channel (shop/configurator/portal)", "webSignal homepage probe (copyright freshness, availability)"],
    facts: ["web.freshness", "web.digital_channel"], // owned here; never re-used as a CP harvest-mode signal (§2.6)
    compute(ctx) {
      const channel = ctx.webFacts.get("digital_channel");
      if (channel && channel.value === "shop_or_configurator") {
        return {
          inputs: { classification: channel.value, evidencePages: channel.evidence.map((e) => e.url) },
          value: "transactional web channel",
          score: 75,
          confidence: webConfidence(ctx, channel),
          reason: `Site runs a shop, configurator or customer portal ("${gist(channel, 80)}") — digitalized customer interface`,
          provenance: [webProv(channel)],
        };
      }
      const web = ctx.nc.webSignal;
      if (!web) return undefined;
      const prov: Provenance = { source: "websignal", ref: web.url, fetchedAt: web.fetchedAt };
      if (!web.ok) {
        return {
          inputs: { url: web.url, ok: false, httpStatus: web.httpStatus ?? null },
          value: "site unreachable",
          score: 18,
          confidence: factorConfidence({ prov, factType: "web", asOf: ctx.asOf, method: "deterministic" }),
          reason: `Website probe failed (HTTP ${web.httpStatus ?? "n/a"}) — weak or absent digital presence`,
          provenance: [prov],
        };
      }
      const scanned = channel !== undefined; // crawl ran, no transactional channel found
      if (web.copyrightYear === undefined && !scanned) return undefined;
      const stale = web.copyrightYear !== undefined ? ctx.asOf.getUTCFullYear() - web.copyrightYear : undefined;
      const score = stale === undefined ? 45 : stale >= 3 ? 22 : stale === 2 ? 40 : scanned ? 55 : 62;
      return {
        inputs: {
          url: web.url,
          copyrightYear: web.copyrightYear ?? null,
          staleYears: stale ?? null,
          transactionalChannel: scanned ? false : null,
        },
        value: web.copyrightYear !== undefined ? `© ${web.copyrightYear}` : "brochure site",
        score,
        confidence:
          scanned && channel
            ? webConfidence(ctx, channel, { absence: true })
            : factorConfidence({ prov, factType: "web", asOf: ctx.asOf, method: "deterministic" }),
        reason:
          stale !== undefined && stale >= 2
            ? `Website copyright stuck at ${web.copyrightYear} — paper-era digital signals`
            : scanned
              ? `Maintained brochure site, no shop/configurator/portal found on the crawled pages`
              : `Website maintained (© ${web.copyrightYear}); systems stack not yet visible`,
        provenance: [prov],
      };
    },
  },
];

// ------------------------------------------------ AQ · legal & risk

const aqLegal: SignalDecl[] = [
  {
    id: "aq.legal.insolvency_compliance",
    dimension: "aq",
    pillar: "aq.legal",
    label: "Insolvency & compliance record",
    weight: 0.3,
    direction: "ladder",
    availability: "A",
    inputs: ["registry status flags (company only; owner cross-links not yet collected)"],
    facts: ["registry.compliance_record"],
    compute(ctx) {
      const status = ctx.nc.status;
      if (!status || status.value !== "active") return undefined; // inactive is gated (G1) before factors
      return {
        inputs: { registryStatus: status.value },
        value: "no adverse registry flags",
        score: 85,
        confidence: factorConfidence({
          prov: status.prov,
          factType: "registry",
          asOf: ctx.asOf,
          baseOverride: 0.7, // covers the company record only — no insolvency-register or sanctions cross-check yet
          method: "deterministic",
        }),
        reason: "Registry shows an active record with no bankruptcy/winding-up flags; affiliated-company and sanctions checks not yet collected",
        provenance: [status.prov],
      };
    },
  },
  {
    id: "aq.legal.litigation_press",
    dimension: "aq",
    pillar: "aq.legal",
    label: "Litigation & adverse press",
    weight: 0.2,
    direction: "ladder",
    availability: "B",
    inputs: ["press archives (not yet collected)"],
    facts: ["press.adverse"],
    compute: notYetCollected,
  },
  {
    id: "aq.legal.environmental",
    dimension: "aq",
    pillar: "aq.legal",
    label: "Environmental site risk",
    weight: 0.25,
    direction: "ladder",
    availability: "A/B",
    inputs: ["industry.code → sector base rates (site registers not yet collected)"],
    facts: ["industry.environmental_class"],
    compute(ctx) {
      const code = ctx.nc.industry?.value.code;
      if (!code || !ctx.nc.industry) return undefined;
      const cls = environmentalClassForIndustry(code);
      const score = cls === "low" ? 80 : cls === "moderate" ? 55 : 35;
      const warns: WarnSpec[] =
        cls === "high"
          ? [
              {
                flagId: "warn.aq.environmental_sector",
                label: "High environmental base-rate sector",
                detail: `NACE ${code} is a high site-risk sector (coating/foundry/chemicals class) — phase-I environmental review is a mandatory post-LOI item`,
              },
            ]
          : [];
      return {
        inputs: { industryCode: code, environmentalClass: cls },
        value: cls,
        score,
        confidence: factorConfidence({
          prov: ctx.nc.industry.prov,
          factType: "registry",
          asOf: ctx.asOf,
          baseOverride: 0.4, // sector base rate only; emissions/permit registers not yet collected
          method: "deterministic",
        }),
        reason: `Sector base rate: ${cls} environmental risk for NACE ${code}; site-level registers not yet collected`,
        provenance: [ctx.nc.industry.prov],
        warns,
      };
    },
  },
  {
    id: "aq.legal.licenses_concessions",
    dimension: "aq",
    pillar: "aq.legal",
    label: "License / concession dependence",
    weight: 0.15,
    direction: "ladder",
    availability: "A/B",
    inputs: ["permit registers (not yet collected)"],
    facts: ["registry.licenses"],
    compute: notYetCollected,
  },
  {
    id: "aq.legal.structure_cleanliness",
    dimension: "aq",
    pillar: "aq.legal",
    label: "Ownership structure cleanliness",
    weight: 0.1,
    direction: "ladder",
    availability: "A",
    inputs: ["ownership signal (registry group/natural-person flags)"],
    facts: ["ownership.structure"], // owned here — negotiation complexity is NOT re-scored in CP (§2.6)
    compute(ctx) {
      const own = ctx.nc.ownership;
      if (!own || (own.value.inGroup === undefined && own.value.ownedByNaturalPersons === undefined))
        return undefined;
      let score: number;
      let readout: string;
      if (own.value.ownedByNaturalPersons) {
        score = 85;
        readout = "owned by natural persons (registry-confirmed)";
      } else if (own.value.inGroup) {
        score = 30;
        readout = `part of a corporate group${own.value.parentName ? ` (parent: ${own.value.parentName})` : ""}`;
      } else {
        score = 70;
        readout = "independent — not part of a corporate group";
      }
      return {
        inputs: {
          inGroup: own.value.inGroup ?? null,
          ownedByNaturalPersons: own.value.ownedByNaturalPersons ?? null,
          parentName: own.value.parentName ?? null,
        },
        value: readout,
        score,
        confidence: factorConfidence({ prov: own.prov, factType: "registry", asOf: ctx.asOf }),
        reason: `Registry ownership signal: ${readout}; shareholder list detail not yet collected`,
        provenance: [own.prov],
      };
    },
  },
];

// ------------------------------------------------ CP · close probability

const cp: SignalDecl[] = [
  {
    id: "cp.owner_age",
    dimension: "cp",
    pillar: "cp",
    label: "Owner age",
    weight: 0.2,
    direction: "band",
    availability: "A",
    inputs: ["officers.birthYear (year only — GDPR minimization)"],
    facts: ["officer.oldest_exec_age"], // owned here — AQ uses role structure, never age (§2.6)
    compute(ctx) {
      if (!ctx.nc.officers) return undefined;
      const pool = ctx.execsWithAge.length > 0 ? ctx.execsWithAge : ctx.officersWithAge;
      if (pool.length === 0) return undefined;
      const oldest = pool.reduce((a, b) => (a.age >= b.age ? a : b));
      const score = Math.round(
        piecewise(oldest.age, [[48, 10], [55, 50], [58, 65], [60, 90], [64, 100], [72, 100], [80, 80]]),
      );
      return {
        inputs: {
          birthYear: oldest.officer.birthYear,
          asOf: ctx.asOf.toISOString().slice(0, 10),
          role: oldest.officer.role,
          corroboratedOnSite: ctx.officersCorroborated,
        },
        value: oldest.age,
        score,
        confidence: factorConfidence({
          prov: ctx.nc.officers.prov,
          factType: "registry",
          asOf: ctx.asOf,
          corroboratingSources: ctx.officersCorroborated ? 1 : 0,
        }),
        reason: `${oldest.officer.name} (${oldest.officer.role}) is ~${oldest.age} at scoring date${
          oldest.age >= 58 ? " — prime succession window" : oldest.age >= 55 ? " — approaching the succession window" : ""
        }${ctx.officersCorroborated ? "; still named on the company site" : ""}`,
        provenance: [ctx.nc.officers.prov],
      };
    },
  },
  {
    id: "cp.tenure_founder",
    dimension: "cp",
    pillar: "cp",
    label: "Tenure / founder-led",
    weight: 0.12,
    direction: "up",
    availability: "A",
    inputs: ["incorporated (appointment dates not yet collected — company-age proxy)"],
    facts: ["company.age"], // company age lives here; AQ has no company-age factor
    compute(ctx) {
      if (ctx.companyAgeYears === undefined || !ctx.nc.incorporated) return undefined;
      if (ctx.officers.length === 0) return undefined; // tenure needs a leadership record to attach to
      const age = ctx.companyAgeYears;
      const score = Math.round(piecewise(age, [[4, 15], [8, 25], [15, 65], [25, 88]]));
      return {
        inputs: {
          companyAgeYears: age,
          incorporated: ctx.nc.incorporated.value,
          foundingYearCorroborated: ctx.foundingCorroborated,
        },
        value: `${age}y`,
        score,
        confidence: factorConfidence({
          prov: ctx.nc.incorporated.prov,
          factType: "registry",
          asOf: ctx.asOf,
          baseOverride: 0.5, // proxy: appointment dates/founder status not yet collected
          method: "deterministic",
          corroboratingSources: ctx.foundingCorroborated ? 1 : 0,
        }),
        reason: `Company is ~${age} years old with registered leadership — tenure proxied from company age (appointment dates not yet collected)${ctx.foundingCorroborated ? "; founding year confirmed on the company site" : ""}`,
        provenance: [ctx.nc.incorporated.prov],
      };
    },
  },
  {
    id: "cp.no_successor_visible",
    dimension: "cp",
    pillar: "cp",
    label: "No visible successor",
    weight: 0.13,
    direction: "ladder",
    availability: "A/B",
    inputs: ["officers ages + same-surname heuristic"],
    facts: ["officer.junior_bench"],
    compute(ctx) {
      if (!ctx.nc.officers || ctx.officersWithAge.length === 0) return undefined;
      const youngest = ctx.officersWithAge.reduce((a, b) => (a.age <= b.age ? a : b));
      const pool = ctx.execsWithAge.length > 0 ? ctx.execsWithAge : ctx.officersWithAge;
      const oldest = pool.reduce((a, b) => (a.age >= b.age ? a : b));
      const surname = (n: string) => n.trim().split(/\s+/).at(-1)?.toLowerCase() ?? "";
      const familyJunior = ctx.officersWithAge.find(
        (o) =>
          o.officer !== oldest.officer &&
          o.age <= oldest.age - 15 &&
          surname(o.officer.name) === surname(oldest.officer.name),
      );
      let score: number;
      let readout: string;
      if (familyJunior) {
        score = 15;
        readout = `younger same-surname officer registered (${familyJunior.officer.name}, ~${familyJunior.age}) — succession may be arranged internally`;
      } else if (youngest.age >= 50) {
        score = 75;
        readout = "no registered officer under 50 — no successor visible (private arrangements stay invisible)";
      } else if (youngest.age >= 40) {
        score = 55;
        readout = `youngest registered officer is ~${youngest.age} — ambiguous succession picture`;
      } else {
        score = 40;
        readout = `a younger officer (~${youngest.age}) is registered — possible successor bench`;
      }
      return {
        inputs: { youngestAge: youngest.age, oldestExecAge: oldest.age, sameSurnameJunior: Boolean(familyJunior) },
        value: readout.split(" — ")[0],
        score,
        confidence: factorConfidence({
          prov: ctx.nc.officers.prov,
          factType: "registry",
          asOf: ctx.asOf,
          baseOverride: 0.55, // shareholder lists / team pages not yet collected
          method: "deterministic",
        }),
        reason: readout[0].toUpperCase() + readout.slice(1),
        provenance: [ctx.nc.officers.prov],
      };
    },
  },
  {
    id: "cp.for_sale_signals",
    dimension: "cp",
    pillar: "cp",
    label: "For-sale signals",
    weight: 0.17,
    direction: "ladder",
    availability: "B",
    inputs: ["succession-marketplace listings (not yet collected)"],
    facts: ["market.for_sale_listing"],
    compute: notYetCollected,
  },
  {
    id: "cp.stagnation",
    dimension: "cp",
    pillar: "cp",
    label: "Harvest-mode stagnation",
    weight: 0.08,
    direction: "ladder",
    availability: "A/B",
    inputs: ["headcount trend (single snapshot today — needs history)"],
    facts: ["headcount.trend"], // headcount ONLY — financial trend is owned by aq.fin.profit_trend (§2.6)
    compute: notYetCollected,
  },
  {
    id: "cp.ask_realism",
    dimension: "cp",
    pillar: "cp",
    label: "Ask realism",
    weight: 0.12,
    direction: "band",
    availability: "B",
    inputs: ["broker ask (off-market leads have none — null)"],
    facts: ["market.ask"],
    compute: notYetCollected,
  },
  {
    id: "cp.channel",
    dimension: "cp",
    pillar: "cp",
    label: "Sourcing channel",
    weight: 0.08,
    direction: "ladder",
    availability: "B",
    inputs: ["lead origin (registry sweep = off-market)"],
    facts: ["lead.channel"],
    compute(ctx) {
      // All v1 leads surface from proprietary registry sweeps: off-market.
      // Scored on the surfacing mode alone — succession strength is owned
      // by the dedicated CP factors and never double-counted here.
      const prov = ctx.nc.name.prov;
      return {
        inputs: { channel: "off_market_registry_sourced" },
        value: "off-market",
        score: 45,
        confidence: factorConfidence({
          prov,
          factType: "registry",
          asOf: ctx.asOf,
          baseOverride: 0.7,
          method: "deterministic",
        }),
        reason: "Sourced proprietarily from a registry sweep — off-market lead, no broker competition but colder outreach",
        provenance: [prov],
      };
    },
  },
  {
    id: "cp.regulatory_closing_risk",
    dimension: "cp",
    pillar: "cp",
    label: "Regulatory closing risk",
    weight: 0.1,
    direction: "ladder",
    availability: "B",
    inputs: ["industry.code → AWV sector lists (non-EU acquirer FDI screening)"],
    facts: ["industry.fdi_class"],
    compute(ctx) {
      const code = ctx.nc.industry?.value.code;
      if (!code || !ctx.nc.industry) return undefined;
      const cls = fdiClassForIndustry(code);
      const score = cls === "mandatory" ? 40 : cls === "gray_zone" ? 70 : 100;
      const warns: WarnSpec[] =
        cls === "mandatory"
          ? [
              {
                flagId: "warn.cp.fdi_screening",
                label: "FDI screening expected",
                detail: `NACE ${code} falls in a mandatory-notification sector for a non-EU acquirer (AWV) — expect +3–6 months to close; never a disqualifier`,
              },
            ]
          : [];
      return {
        inputs: { industryCode: code, fdiClass: cls },
        value: cls === "none" ? "no screening exposure" : cls.replace("_", " "),
        score,
        confidence: factorConfidence({
          prov: ctx.nc.industry.prov,
          factType: "registry",
          asOf: ctx.asOf,
          baseOverride: 0.45, // sector-list mapping; product-level classification not yet collected
          method: "deterministic",
        }),
        reason:
          cls === "mandatory"
            ? `NACE ${code} is in a mandatory FDI-notification sector for a non-EU acquirer — slower close, not a gate`
            : cls === "gray_zone"
              ? `NACE ${code} sits in a voluntary-filing gray zone for FDI screening`
              : "No FDI-screening exposure from the sector classification",
        provenance: [ctx.nc.industry.prov],
        warns,
      };
    },
  },
];

// ------------------------------------------------ SO · stand-out quality

const soTech: SignalDecl[] = [
  {
    id: "so.tech.patent_portfolio",
    dimension: "so",
    pillar: "so.tech",
    label: "Patent portfolio",
    weight: 0.3,
    direction: "ladder",
    availability: "A",
    inputs: ["patents (EPO Linked Open Data, exact applicant-name+country match)"],
    facts: ["patents.portfolio"], // patents live in SO — AQ durability uses qualification barriers (§2.6)
    compute(ctx) {
      const pat = ctx.nc.patents;
      if (!pat) return undefined; // never conclusively scanned — unknown, not absent
      const families = pat.list;
      const n = families.length;
      const granted = families.filter((f) => f.granted).length;
      const newestFiling = families
        .map((f) => f.filingDate ?? "")
        .filter(Boolean)
        .sort()
        .at(-1);
      const recentFiling =
        newestFiling !== undefined && ctx.asOf.getUTCFullYear() - Number(newestFiling.slice(0, 4)) <= 10;

      // §5 ladder: 0 → 20 (floor, not 0 — trade-secret strategies are
      // legitimate), 1–2 → 55, 3–5 → 80, >5 incl. recent filings → 95.
      let score: number;
      let readout: string;
      if (n === 0) {
        score = 20;
        readout = "no EP patent families under exact applicant match (observed absence)";
      } else if (n <= 2) {
        score = 55;
        readout = `${n} EP patent famil${n === 1 ? "y" : "ies"}`;
      } else if (n <= 5) {
        score = 80;
        readout = `${n} EP patent families`;
      } else {
        score = recentFiling ? 95 : 80;
        readout = `${n} EP patent families${recentFiling ? " incl. recent filings" : ""}`;
      }
      const examples = families
        .slice(0, 3)
        .map((f) => `${f.publicationNumber ?? f.applicationNumber}${f.title ? ` "${f.title}"` : ""}`)
        .join("; ");
      return {
        inputs: {
          familyCount: n,
          grantedCount: granted,
          newestFiling: newestFiling ?? null,
          applicantMatch: families[0]?.applicantName ?? null,
          matchMethod: families[0]?.matchMethod ?? "exact-normalized-name+country",
          coverage: "EP publications only (EPO LOD) — national-only filings not visible",
        },
        value: n,
        score,
        confidence: factorConfidence({
          prov: pat.prov,
          factType: "registry",
          asOf: ctx.asOf,
          // Observed absence is weaker evidence than presence: the source
          // covers EP publications only, so national-only portfolios are
          // invisible. Presence keeps the official-database base (0.9).
          baseOverride: n === 0 ? 0.6 : undefined,
        }),
        reason:
          n === 0
            ? `EPO register lookup found no EP applications for this exact applicant name and country — floor score (trade-secret strategies are legitimate); national-only filings would not appear here`
            : `${readout}, ${granted} granted${newestFiling ? `, newest filing ${newestFiling}` : ""} — e.g. ${examples}`,
        provenance: [pat.prov],
      };
    },
  },
  {
    id: "so.tech.patent_quality",
    dimension: "so",
    pillar: "so.tech",
    label: "Patent quality",
    weight: 0.2,
    direction: "up",
    availability: "A",
    // EPO Linked Open Data (our patent source) carries no citation or
    // legal-status data; quality inputs would need EPO OPS (registered key).
    inputs: ["citations/legal status (not yet collected)"],
    facts: ["patents.quality"],
    compute: notYetCollected,
  },
  {
    id: "so.tech.rnd_intensity",
    dimension: "so",
    pillar: "so.tech",
    label: "R&D intensity",
    weight: 0.25,
    direction: "ladder",
    availability: "A/B",
    inputs: ["webFacts.rnd_signals (R&D function / research collaborations / public grants)"],
    facts: ["rnd.signals"],
    compute(ctx) {
      const fact = ctx.webFacts.get("rnd_signals");
      if (!fact) return undefined;
      const cats = parseJsonArray(fact.value);
      const score = cats.length >= 2 ? 75 : cats.length === 1 ? 55 : 25;
      const labels: Record<string, string> = {
        rnd_function: "own R&D/development function",
        research_collaboration: "research-institute collaboration",
        public_grants: "competitive public innovation funding",
      };
      return {
        inputs: { categories: cats, evidencePages: fact.evidence.map((e) => e.url) },
        value: cats.length > 0 ? cats.map((c) => labels[c] ?? c).join(" + ") : "no R&D signals found",
        score,
        confidence: webConfidence(ctx, fact, { absence: cats.length === 0 }),
        reason:
          cats.length > 0
            ? `Site shows ${cats.map((c) => labels[c] ?? c).join(" and ")} ("${gist(fact, 80)}")`
            : "No R&D function, research collaborations or grant references on the crawled pages",
        provenance: [webProv(fact)],
      };
    },
  },
  {
    id: "so.tech.engineering_talent",
    dimension: "so",
    pillar: "so.tech",
    label: "Engineering talent share",
    weight: 0.25,
    direction: "up",
    availability: "B",
    inputs: ["webFacts.engineering_roles (role-keyword mix on site/careers pages)"],
    facts: ["jobs.engineering_share"],
    compute(ctx) {
      const fact = ctx.webFacts.get("engineering_roles");
      if (!fact) return undefined;
      let mix: { engineering: number; total: number };
      try {
        mix = JSON.parse(fact.value) as { engineering: number; total: number };
      } catch {
        return undefined;
      }
      if (!mix || typeof mix.total !== "number" || mix.total <= 0) return undefined;
      const share = mix.engineering / mix.total;
      const score = share >= 0.5 ? 78 : share >= 0.3 ? 62 : share > 0 ? 45 : 25;
      return {
        inputs: { engineeringKeywords: mix.engineering, totalRoleKeywords: mix.total, share: Math.round(share * 100) / 100 },
        value: `${Math.round(share * 100)}% engineering keywords`,
        score,
        confidence: webConfidence(ctx, fact, { absence: mix.engineering === 0 }),
        reason:
          mix.engineering > 0
            ? `${mix.engineering} of ${mix.total} role keywords on the site are engineering roles ("${gist(fact, 70)}")`
            : `Role keywords on the site are all non-engineering (${mix.total} found) — trade/service talent profile`,
        provenance: [webProv(fact)],
      };
    },
  },
];

const soDiff: SignalDecl[] = [
  {
    id: "so.diff.product_uniqueness",
    dimension: "so",
    pillar: "so.diff",
    label: "Product uniqueness",
    weight: 0.3,
    direction: "ladder",
    availability: "A/B",
    inputs: ["webFacts.product_offering (own products vs services classification)"],
    facts: ["web.product_uniqueness"],
    compute(ctx) {
      const fact = ctx.webFacts.get("product_offering");
      if (!fact) return undefined;
      const cls = fact.value;
      const score = cls === "branded_products" ? 68 : cls === "products_and_services" ? 52 : 30;
      return {
        inputs: { classification: cls, evidencePages: fact.evidence.map((e) => e.url) },
        value: cls.replace(/_/g, " "),
        score,
        confidence: webConfidence(ctx, fact),
        reason:
          cls === "branded_products"
            ? `Site markets own branded products ("${gist(fact, 80)}") — productized, not a pure service shop`
            : cls === "products_and_services"
              ? `Own products alongside services ("${gist(fact, 80)}")`
              : "Services-only positioning — differentiation must come from execution, not product",
        provenance: [webProv(fact)],
      };
    },
  },
  {
    id: "so.diff.niche_leadership",
    dimension: "so",
    pillar: "so.diff",
    label: "Niche leadership",
    weight: 0.3,
    direction: "ladder",
    availability: "B",
    inputs: ["webFacts.leadership_claims (self-published market-position claims)"],
    facts: ["web.niche_leadership"], // owned here — never re-scored in AQ market (§2.6)
    compute(ctx) {
      const fact = ctx.webFacts.get("leadership_claims");
      if (!fact) return undefined;
      const claims = parseJsonArray(fact.value);
      const found = claims.length > 0;
      // Framework P4: self-claims cap at the "claimed" rung until corroborated
      // by an external source (trade association, press) — never higher.
      const warns: WarnSpec[] = found
        ? [
            {
              flagId: "warn.so.leadership_uncorroborated",
              label: "Leadership claim is self-published",
              detail: `Market-position claim ("${claims[0]}") comes from the company's own site — verify against trade associations or industry press before relying on it`,
            },
          ]
        : [];
      return {
        inputs: { claims, evidencePages: fact.evidence.map((e) => e.url) },
        value: found ? `claimed: "${claims[0].slice(0, 60)}"` : "no leadership claims",
        score: found ? 55 : 30,
        confidence: webConfidence(ctx, fact, { absence: !found }),
        reason: found
          ? `Site claims a market-leading position ("${gist(fact, 80)}") — self-published, uncorroborated`
          : "No niche-leadership claims on the crawled pages",
        provenance: [webProv(fact)],
        warns,
      };
    },
  },
  {
    id: "so.diff.technical_authority",
    dimension: "so",
    pillar: "so.diff",
    label: "Technical authority",
    weight: 0.2,
    direction: "ladder",
    availability: "B",
    inputs: ["webFacts.authority_signals (awards / committee seats / publications)"],
    facts: ["web.technical_authority"],
    compute(ctx) {
      const fact = ctx.webFacts.get("authority_signals");
      if (!fact) return undefined;
      const cats = parseJsonArray(fact.value);
      const score = cats.length >= 2 ? 75 : cats.length === 1 ? 58 : 30;
      const labels: Record<string, string> = {
        awards: "industry awards",
        standards_committee: "standards-committee participation",
        publications: "technical publications/talks",
      };
      return {
        inputs: { categories: cats, evidencePages: fact.evidence.map((e) => e.url) },
        value: cats.length > 0 ? cats.map((c) => labels[c] ?? c).join(" + ") : "no external recognition found",
        score,
        confidence: webConfidence(ctx, fact, { absence: cats.length === 0 }),
        reason:
          cats.length > 0
            ? `External recognition visible: ${cats.map((c) => labels[c] ?? c).join(" and ")} ("${gist(fact, 80)}")`
            : "No awards, committee seats or technical publications on the crawled pages",
        provenance: [webProv(fact)],
      };
    },
  },
  {
    id: "so.diff.certification_depth",
    dimension: "so",
    pillar: "so.diff",
    label: "Certification depth",
    weight: 0.2,
    direction: "ladder",
    availability: "A/B",
    inputs: ["webFacts.certifications (claims; certifier-register corroboration not yet collected)"],
    facts: ["certs.high_barrier"],
    compute(ctx) {
      const fact = ctx.webFacts.get("certifications");
      if (!fact) return undefined;
      let names: string[] = [];
      let highBarrier: string[] = [];
      try {
        const parsed = JSON.parse(fact.value) as { names?: string[]; highBarrier?: string[] };
        names = parsed.names ?? [];
        highBarrier = parsed.highBarrier ?? [];
      } catch {
        names = parseJsonArray(fact.value);
      }
      // Claims-only rung: a register-verified high-barrier cert would score ~85;
      // the uncorroborated claim stops at 68 with a verification warn (P4).
      const score = highBarrier.length > 0 ? 68 : names.length > 0 ? 55 : 30;
      const warns: WarnSpec[] =
        highBarrier.length > 0
          ? [
              {
                flagId: "warn.so.cert_uncorroborated",
                label: "Certification claimed, not register-verified",
                detail: `${highBarrier.join(", ")} claimed on the company site — certifier-register verification not yet collected`,
              },
            ]
          : [];
      return {
        inputs: { certifications: names, highBarrier, evidencePages: fact.evidence.map((e) => e.url) },
        value: names.length > 0 ? names.slice(0, 4).join(", ") : "none found",
        score,
        confidence: webConfidence(ctx, fact, { absence: names.length === 0 }),
        reason:
          highBarrier.length > 0
            ? `High-barrier certification claimed: ${highBarrier.join(", ")} — a real audit regime if verified`
            : names.length > 0
              ? `Standard certifications claimed (${names.slice(0, 3).join(", ")}) — table stakes, some quality discipline`
              : "No certification references on the crawled pages",
        provenance: [webProv(fact)],
        warns,
      };
    },
  },
];

const soStory: SignalDecl[] = [
  {
    id: "so.story.clarity",
    dimension: "so",
    pillar: "so.story",
    label: "Two-sentence pitch clarity",
    weight: 0.25,
    direction: "ladder",
    availability: "B",
    inputs: ["LLM pitch generation + rubric (arrives as a pre-populated field; not yet collected)"],
    facts: ["story.clarity"],
    compute: notYetCollected,
  },
  {
    id: "so.story.scalability",
    dimension: "so",
    pillar: "so.story",
    label: "Concept scalability",
    weight: 0.25,
    direction: "ladder",
    availability: "B",
    inputs: ["webFacts.export_orientation (site languages + export references)"],
    facts: ["story.scalability"],
    compute(ctx) {
      const fact = ctx.webFacts.get("export_orientation");
      if (!fact) return undefined;
      let languages = 1;
      let exportSignals: string[] = [];
      try {
        const parsed = JSON.parse(fact.value) as { languages?: number; exportSignals?: string[] };
        languages = parsed.languages ?? 1;
        exportSignals = parsed.exportSignals ?? [];
      } catch {
        return undefined;
      }
      const strong = languages >= 3 || exportSignals.length >= 2;
      const some = languages === 2 || exportSignals.length === 1;
      const score = strong ? 70 : some ? 55 : 32;
      return {
        inputs: { siteLanguages: languages, exportSignals },
        value: strong
          ? `international (${languages} languages, ${exportSignals.length} export refs)`
          : some
            ? "some cross-border reach"
            : "home-market focus",
        score,
        confidence: webConfidence(ctx, fact, { absence: !strong && !some }),
        reason: strong
          ? `Site in ${languages} language(s) with export references ("${gist(fact, 70)}") — the concept already travels`
          : some
            ? `Limited international signals (${languages} language(s), ${exportSignals.length} export reference)`
            : "Single-language site, no export references — geography-bound as presented",
        provenance: [webProv(fact)],
      };
    },
  },
  {
    id: "so.story.wow_vs_commodity",
    dimension: "so",
    pillar: "so.story",
    label: "Wow vs commodity",
    weight: 0.2,
    direction: "ladder",
    availability: "B",
    inputs: ["LLM commodity→frontier classification (not yet collected)"],
    facts: ["story.wow"],
    compute: notYetCollected,
  },
  {
    id: "so.story.market_resonance",
    dimension: "so",
    pillar: "so.story",
    label: "Exit-market resonance",
    weight: 0.3,
    direction: "ladder",
    availability: "B",
    inputs: ["industry.code → curated resonance profile (default in-public-2026)"],
    facts: ["industry.resonance_class"],
    compute(ctx) {
      const code = ctx.nc.industry?.value.code;
      if (!code || !ctx.nc.industry) return undefined;
      const match = resonanceForIndustry(code);
      return {
        inputs: { industryCode: code, profile: RESONANCE_PROFILE_ID, heat: match.heat, theme: match.theme ?? null },
        value: match.theme ? `${match.heat} (${match.theme})` : match.heat,
        score: match.score,
        confidence: factorConfidence({
          prov: ctx.nc.industry.prov,
          factType: "registry",
          asOf: ctx.asOf,
          baseOverride: 0.75 * resonanceStalenessPenalty(ctx.asOf), // curated table; staleness >2 quarters penalizes confidence, not score (§5.3)
          method: "deterministic",
        }),
        reason: match.theme
          ? `NACE ${code} maps to "${match.theme}" — a ${match.heat} theme for the ${RESONANCE_PROFILE_ID} investor profile`
          : `NACE ${code} does not map to a resonant theme for the ${RESONANCE_PROFILE_ID} profile`,
        provenance: [ctx.nc.industry.prov],
      };
    },
  },
];

// ---------------------------------------------------------------- registry

export const SIGNALS: SignalDecl[] = [
  ...aqFin,
  ...aqDur,
  ...aqMkt,
  ...aqOps,
  ...aqLegal,
  ...cp,
  ...soTech,
  ...soDiff,
  ...soStory,
];

export interface PillarDecl {
  id: PillarId;
  dimension: DimensionId;
  label: string;
  /** Weight within its dimension; pillar weights per dimension sum to 1. */
  weight: number;
}

export const PILLARS: PillarDecl[] = [
  { id: "aq.fin", dimension: "aq", label: "Financial quality", weight: 0.45 },
  { id: "aq.dur", dimension: "aq", label: "Durability & switching costs", weight: 0.15 },
  { id: "aq.mkt", dimension: "aq", label: "Market", weight: 0.15 },
  { id: "aq.ops", dimension: "aq", label: "Operations & transferability", weight: 0.15 },
  { id: "aq.legal", dimension: "aq", label: "Legal & risk", weight: 0.1 },
  { id: "cp", dimension: "cp", label: "Close probability", weight: 1 },
  { id: "so.tech", dimension: "so", label: "Technology & IP substance", weight: 0.3 },
  { id: "so.diff", dimension: "so", label: "Differentiation & niche leadership", weight: 0.3 },
  { id: "so.story", dimension: "so", label: "Equity story", weight: 0.4 },
];

export const DIMENSION_LABELS: Record<DimensionId, string> = {
  aq: "AcquisitionQuality",
  cp: "CloseProbability",
  so: "StandOutQuality",
};

/**
 * Registry invariants (§2.5/§2.6): factor weights sum to 1 per pillar,
 * pillar weights sum to 1 per dimension, and every fact key has exactly
 * one owning factor. Returns a list of violations (empty = valid).
 */
export function validateRegistry(): string[] {
  const problems: string[] = [];
  const eps = 1e-6;

  for (const pillar of PILLARS) {
    const factors = SIGNALS.filter((s) => s.pillar === pillar.id);
    const sum = factors.reduce((a, s) => a + s.weight, 0);
    if (Math.abs(sum - 1) > eps) {
      problems.push(`pillar ${pillar.id}: factor weights sum to ${sum.toFixed(4)}, expected 1`);
    }
  }
  for (const dim of ["aq", "cp", "so"] as const) {
    const pillars = PILLARS.filter((p) => p.dimension === dim);
    const sum = pillars.reduce((a, p) => a + p.weight, 0);
    if (Math.abs(sum - 1) > eps) {
      problems.push(`dimension ${dim}: pillar weights sum to ${sum.toFixed(4)}, expected 1`);
    }
  }

  const factOwners = new Map<string, string>();
  for (const s of SIGNALS) {
    for (const fact of s.facts) {
      const owner = factOwners.get(fact);
      if (owner) problems.push(`fact "${fact}" owned by both ${owner} and ${s.id}`);
      else factOwners.set(fact, s.id);
    }
  }

  const ids = new Set<string>();
  for (const s of SIGNALS) {
    if (ids.has(s.id)) problems.push(`duplicate signal id ${s.id}`);
    ids.add(s.id);
  }
  return problems;
}
