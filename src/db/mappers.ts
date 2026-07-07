import type { InferSelectModel } from "drizzle-orm";
import type {
  BuyBox,
  CohortStats,
  DimensionWeights,
  FinancialYear,
  NormalizedCompany,
  Officer,
  PatentFamily,
  Provenance,
  WebFact,
  WebFactKey,
} from "@/lib/types";
import { DEFAULT_DIMENSION_WEIGHTS } from "@/lib/types";
import type { companies, financials, officers, patents, theses, webSignals } from "./schema";

export type CompanyRow = InferSelectModel<typeof companies>;
export type OfficerRow = InferSelectModel<typeof officers>;
export type FinancialRow = InferSelectModel<typeof financials>;
export type ThesisRow = InferSelectModel<typeof theses>;
export type WebSignalRow = InferSelectModel<typeof webSignals>;
export type PatentRow = InferSelectModel<typeof patents>;

export interface CompanyBundle {
  company: CompanyRow;
  officers: OfficerRow[];
  financials: FinancialRow[];
  /** Website-enrichment facts (P1-05); optional — absent pre-enrichment. */
  webSignals?: WebSignalRow[];
  /** Matched EP patent applications (P1-06); optional — absent pre-scan. */
  patents?: PatentRow[];
  /** Derived registry-cohort stats (P1-06); optional. */
  cohort?: CohortStats;
}

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** Rebuild the connector-shaped NormalizedCompany from DB rows for scoring/AI. */
export function bundleToNormalized(bundle: CompanyBundle): NormalizedCompany {
  const { company } = bundle;
  const provMap = parseJson<Record<string, Provenance>>(company.provJson, {});
  const fallbackProv: Provenance = provMap.name ?? {
    source: "gleif",
    ref: company.registryKey,
    fetchedAt: company.lastSyncedAt,
  };
  const p = (field: string): Provenance => provMap[field] ?? fallbackProv;
  const fv = <T>(field: string, value: T | null | undefined) =>
    value === null || value === undefined ? undefined : { value, prov: p(field) };

  const officerList: Officer[] = bundle.officers.map((o) => ({
    name: o.name,
    role: o.role,
    roleCode: o.roleCode ?? undefined,
    birthYear: o.birthYear ?? undefined,
    active: o.active,
  }));

  const years: FinancialYear[] = mergeFinancialRows(bundle.financials);

  return {
    registryKey: company.registryKey,
    country: company.country,
    name: { value: company.name, prov: p("name") },
    registryId: fv("registryId", company.registryId),
    lei: fv("lei", company.lei),
    legalForm: fv("legalForm", company.legalForm),
    status: fv("status", (company.status ?? undefined) as "active" | "inactive" | "unknown" | undefined),
    address: fv("address", {
      line: company.addressLine ?? undefined,
      postalCode: company.postalCode ?? undefined,
      city: company.city ?? undefined,
      region: company.region ?? undefined,
    }),
    industry:
      company.industryCode || company.industryLabel
        ? {
            value: {
              code: company.industryCode ?? undefined,
              system: (company.industrySystem ?? "OTHER") as "NACE" | "NAF" | "DK" | "ELF" | "OTHER",
              label: company.industryLabel ?? undefined,
            },
            prov: p("industry"),
          }
        : undefined,
    incorporated: fv("incorporated", company.incorporated),
    employees:
      company.employeesCount !== null || company.employeesMin !== null
        ? {
            value: {
              count: company.employeesCount ?? undefined,
              min: company.employeesMin ?? undefined,
              max: company.employeesMax ?? undefined,
              year: company.employeesYear ?? undefined,
            },
            prov: p("employees"),
          }
        : undefined,
    website: fv("website", company.website),
    email: fv("email", company.email),
    phone: fv("phone", company.phone),
    description: fv("description", company.description),
    ownership:
      company.inGroup !== null || company.ownedByNaturalPersons !== null
        ? {
            value: {
              inGroup: company.inGroup ?? undefined,
              ownedByNaturalPersons: company.ownedByNaturalPersons ?? undefined,
              parentName: company.parentName ?? undefined,
            },
            prov: p("ownership"),
          }
        : undefined,
    officers:
      officerList.length > 0
        ? { list: officerList, prov: p("officers") }
        : undefined,
    financials: years.length > 0 ? { years, prov: p("financials") } : undefined,
    webSignal: company.webFetchedAt
      ? {
          url: company.website ?? "",
          ok: company.webOk ?? false,
          httpStatus: company.webHttpStatus ?? undefined,
          title: company.webTitle ?? undefined,
          copyrightYear: company.webCopyrightYear ?? undefined,
          lastModified: company.webLastModified ?? undefined,
          fetchedAt: company.webFetchedAt,
        }
      : undefined,
    webFacts:
      bundle.webSignals && bundle.webSignals.length > 0
        ? bundle.webSignals.map(
            (row): WebFact => ({
              key: row.key as WebFactKey,
              value: row.value,
              evidence: parseJson<{ url: string; snippet: string }[]>(row.evidenceJson, []),
              fetchedAt: row.fetchedAt,
            }),
          )
        : undefined,
    // A recorded scan with zero rows is an OBSERVED ABSENCE (empty list);
    // no patentsScannedAt means never conclusively scanned (undefined).
    patents: company.patentsScannedAt
      ? {
          list: (bundle.patents ?? []).map(
            (row): PatentFamily => ({
              applicationNumber: row.applicationNumber,
              publicationNumber: row.publicationNumber ?? undefined,
              filingDate: row.filingDate ?? undefined,
              granted: row.granted,
              title: row.title ?? undefined,
              ipcClass: row.ipcClass ?? undefined,
              applicantName: row.applicantName,
              applicantCountry: row.applicantCountry ?? undefined,
              matchMethod: row.matchMethod,
            }),
          ),
          prov: {
            source: "epo-lod",
            ref: bundle.patents?.[0]?.ref ?? "https://data.epo.org/linked-data/",
            fetchedAt: company.patentsScannedAt,
          },
        }
      : undefined,
    cohort: bundle.cohort
      ? {
          value: bundle.cohort,
          prov: {
            source: "derived",
            ref: `ingested-cohort:${bundle.cohort.cohortKey}`,
            fetchedAt: `${bundle.cohort.computedAt}T00:00:00.000Z`,
            method: "deterministic",
          },
        }
      : undefined,
    registryUrl: company.registryUrl ?? undefined,
  };
}

/**
 * Merge per-source financial rows into one series: prefer the row with net
 * income (filed accounts) per year, fill missing metrics from other sources.
 */
export function mergeFinancialRows(rows: FinancialRow[]): FinancialYear[] {
  const byYear = new Map<number, FinancialYear>();
  const sorted = [...rows].sort((a, b) => {
    const aScore = (a.netIncome !== null ? 2 : 0) + (a.revenue !== null ? 1 : 0);
    const bScore = (b.netIncome !== null ? 2 : 0) + (b.revenue !== null ? 1 : 0);
    return bScore - aScore;
  });
  for (const r of sorted) {
    const existing = byYear.get(r.year);
    if (!existing) {
      byYear.set(r.year, {
        year: r.year,
        currency: r.currency,
        revenue: r.revenue ?? undefined,
        ebitda: r.ebitda ?? undefined,
        ebit: r.ebit ?? undefined,
        netIncome: r.netIncome ?? undefined,
        equity: r.equity ?? undefined,
        totalAssets: r.totalAssets ?? undefined,
        debt: r.debt ?? undefined,
        equityRatioPct: r.equityRatioPct ?? undefined,
        bfrPctRevenue: r.bfrPctRevenue ?? undefined,
        receivableDays: r.receivableDays ?? undefined,
        inventoryDays: r.inventoryDays ?? undefined,
        payableDays: r.payableDays ?? undefined,
        cafPctRevenue: r.cafPctRevenue ?? undefined,
      });
    } else if (existing.currency === r.currency) {
      existing.revenue ??= r.revenue ?? undefined;
      existing.ebitda ??= r.ebitda ?? undefined;
      existing.ebit ??= r.ebit ?? undefined;
      existing.netIncome ??= r.netIncome ?? undefined;
      existing.equity ??= r.equity ?? undefined;
      existing.totalAssets ??= r.totalAssets ?? undefined;
      existing.debt ??= r.debt ?? undefined;
      existing.equityRatioPct ??= r.equityRatioPct ?? undefined;
      existing.bfrPctRevenue ??= r.bfrPctRevenue ?? undefined;
      existing.receivableDays ??= r.receivableDays ?? undefined;
      existing.inventoryDays ??= r.inventoryDays ?? undefined;
      existing.payableDays ??= r.payableDays ?? undefined;
      existing.cafPctRevenue ??= r.cafPctRevenue ?? undefined;
    }
  }
  return [...byYear.values()].sort((a, b) => b.year - a.year);
}

export function thesisToBuyBox(row: ThesisRow): BuyBox {
  return {
    countries: parseJson<string[]>(row.countriesJson, []),
    naceCodes: parseJson<string[]>(row.naceCodesJson, []),
    keywords: parseJson<string[]>(row.keywordsJson, []),
    employeesMin: row.employeesMin ?? undefined,
    employeesMax: row.employeesMax ?? undefined,
    profitMinEur: row.profitMinEur ?? undefined,
    profitMaxEur: row.profitMaxEur ?? undefined,
    revenueMinEur: row.revenueMinEur ?? undefined,
    revenueMaxEur: row.revenueMaxEur ?? undefined,
    minCompanyAgeYears: row.minCompanyAgeYears ?? undefined,
    ownerAgeMin: row.ownerAgeMin ?? undefined,
    maxMultiple: row.maxMultiple ?? undefined,
    weights: normalizeWeights(parseJson<Partial<DimensionWeights>>(row.weightsJson, DEFAULT_DIMENSION_WEIGHTS)),
  };
}

/** Tolerate legacy/partial weights_json rows (pre-P1-02): fall back to §7.1 defaults. */
function normalizeWeights(w: Partial<DimensionWeights>): DimensionWeights {
  if (typeof w.aq === "number" && typeof w.cp === "number" && typeof w.so === "number") {
    return { aq: w.aq, cp: w.cp, so: w.so };
  }
  return DEFAULT_DIMENSION_WEIGHTS;
}
