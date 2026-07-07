import { and, eq, isNotNull, isNull, like, ne, or } from "drizzle-orm";
import type { DB } from ".";
import { schema } from ".";
import type { CohortStats } from "@/lib/types";
import type { CompanyRow } from "./mappers";

/**
 * Derived registry-cohort statistics (P1-06): how many ingested companies
 * share the subject's NACE division × country, and their size profile.
 *
 * NO EXTERNAL FETCH — this is a pure aggregate over rows we already ingested.
 * Because ingestion is thesis-driven and capped per scan, the counts are an
 * observed LOWER BOUND on the true cohort, never a market-size measurement.
 * The scoring factor (aq.mkt.fragmentation) must treat them that way and
 * carry the computation basis as evidence.
 */

/** SME headcount ceiling used for the "roll-up-sized peer" share. */
const SMALL_PEER_MAX_EMPLOYEES = 50;

/** "43.22A" / "43.220" / "4322" → "43"; undefined when not NACE-like. */
export function naceDivision(industryCode: string | null | undefined): string | undefined {
  if (!industryCode) return undefined;
  const m = industryCode.trim().match(/^(\d{2})/);
  return m ? m[1] : undefined;
}

export function computeCohortStats(db: DB, company: CompanyRow): CohortStats | undefined {
  const division = naceDivision(company.industryCode);
  if (!division || !company.country) return undefined;

  const rows = db
    .select({
      id: schema.companies.id,
      employeesCount: schema.companies.employeesCount,
      employeesMin: schema.companies.employeesMin,
      employeesMax: schema.companies.employeesMax,
    })
    .from(schema.companies)
    .where(
      and(
        eq(schema.companies.country, company.country),
        like(schema.companies.industryCode, `${division}%`),
        isNotNull(schema.companies.industryCode),
        // Inactive companies are not roll-up targets; unknown/null status counts.
        or(isNull(schema.companies.status), ne(schema.companies.status, "inactive")),
      ),
    )
    .all();

  if (rows.length === 0) return undefined;

  const headcounts = rows
    .map((r) => r.employeesCount ?? midpoint(r.employeesMin, r.employeesMax))
    .filter((n): n is number => n !== undefined)
    .sort((a, b) => a - b);
  const smallPeerCount = rows.filter((r) => {
    const n = r.employeesCount ?? r.employeesMax ?? undefined;
    return n !== undefined && n <= SMALL_PEER_MAX_EMPLOYEES;
  }).length;

  return {
    cohortKey: `NACE ${division} × ${company.country}`,
    naceDivision: division,
    country: company.country,
    observedCount: rows.length,
    smallPeerCount,
    medianEmployees:
      headcounts.length > 0 ? headcounts[Math.floor(headcounts.length / 2)] : undefined,
    computedAt: new Date().toISOString().slice(0, 10),
  };
}

function midpoint(min: number | null, max: number | null): number | undefined {
  if (min === null || max === null) return undefined;
  return Math.round((min + max) / 2);
}
