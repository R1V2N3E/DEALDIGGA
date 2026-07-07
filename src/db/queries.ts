import { and, desc, eq, inArray, like, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { schema } from "@/db";
import { computeCohortStats } from "./cohort";
import { mergeFinancialRows, type CompanyBundle } from "./mappers";
import { profitEur } from "@/scoring";
import type { FinancialYear, ScoreFlag, ScoreStatus, Tier } from "@/lib/types";

/** Read-side queries shared by API routes and server components. */

/** Canonical-model score summary attached to list rows (framework §7). */
export interface ScoreSummary {
  status: ScoreStatus;
  statusReason: string | null;
  /** Null when the status yields no composite (screened_out/disqualified). */
  dealScore: number | null;
  dealScoreRaw: number | null;
  tier: Tier | null;
  aq: number | null;
  cp: number | null;
  so: number | null;
  /** DataConfidence 0–1. */
  dc: number | null;
  flags: ScoreFlag[];
  computedAt: string;
}

export interface CompanyListItem {
  id: number;
  registryKey: string;
  name: string;
  country: string;
  city: string | null;
  industryCode: string | null;
  industryLabel: string | null;
  employeesCount: number | null;
  employeesMin: number | null;
  employeesMax: number | null;
  incorporated: string | null;
  website: string | null;
  lastSyncedAt: string;
  /** Undefined until the company is scored under the canonical model. */
  score?: ScoreSummary;
  profitEur?: number;
  profitYear?: number;
  profitIsEstimate?: boolean;
  pipelineStage?: string;
}

export type CompanySort = "dealScore" | "aq" | "cp" | "so" | "dc" | "name" | "employees" | "recent";

export interface CompanyListFilters {
  thesisId?: number;
  q?: string;
  country?: string;
  /** Filter on the ranked-model composite (ranked rows only carry one). */
  minDealScore?: number;
  /** Restrict to one lifecycle status, e.g. "ranked" or "enrich". */
  status?: ScoreStatus;
  sort?: CompanySort;
  limit?: number;
  offset?: number;
}

type ScoreRow = typeof schema.scores.$inferSelect;

function parseFlags(raw: string | null): ScoreFlag[] {
  if (!raw) return [];
  try {
    return JSON.parse(raw) as ScoreFlag[];
  } catch {
    return [];
  }
}

/** Map a scores row to the API summary; legacy-model rows return undefined. */
function toScoreSummary(s: ScoreRow | undefined): ScoreSummary | undefined {
  if (!s || !s.status) return undefined;
  return {
    status: s.status as ScoreStatus,
    statusReason: s.statusReason,
    dealScore: s.dealScore,
    dealScoreRaw: s.dealScoreRaw,
    tier: (s.tier as Tier | null) ?? null,
    aq: s.aq,
    cp: s.cp,
    so: s.so,
    dc: s.dc,
    flags: parseFlags(s.flagsJson),
    computedAt: s.computedAt,
  };
}

/** ranked > enrich > stand_out_fail > disqualified > screened_out > unscored. */
const STATUS_ORDER: Record<string, number> = {
  ranked: 0,
  enrich: 1,
  stand_out_fail: 2,
  disqualified: 3,
  screened_out: 4,
};

function statusRank(s: ScoreSummary | undefined): number {
  return s ? (STATUS_ORDER[s.status] ?? 5) : 6;
}

export function listCompanies(db: DB, filters: CompanyListFilters): { items: CompanyListItem[]; total: number } {
  const conditions = [];
  if (filters.q) conditions.push(like(schema.companies.name, `%${filters.q}%`));
  if (filters.country) conditions.push(eq(schema.companies.country, filters.country));
  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const totalRow = db
    .select({ n: sql<number>`count(*)` })
    .from(schema.companies)
    .where(whereClause)
    .get();

  const companies = db.select().from(schema.companies).where(whereClause).all();
  const ids = companies.map((c) => c.id);

  const scoreRows =
    filters.thesisId !== undefined && ids.length > 0
      ? db
          .select()
          .from(schema.scores)
          .where(and(eq(schema.scores.thesisId, filters.thesisId), inArray(schema.scores.companyId, ids)))
          .all()
      : ids.length > 0
        ? db.select().from(schema.scores).where(inArray(schema.scores.companyId, ids)).all()
        : [];

  const bestScore = new Map<number, (typeof scoreRows)[number]>();
  for (const s of scoreRows) {
    const cur = bestScore.get(s.companyId);
    if (!cur) {
      bestScore.set(s.companyId, s);
      continue;
    }
    // Prefer the healthiest status, then the highest composite.
    const a = toScoreSummary(s);
    const b = toScoreSummary(cur);
    const byStatus = statusRank(a) - statusRank(b);
    if (byStatus < 0 || (byStatus === 0 && (a?.dealScore ?? -1) > (b?.dealScore ?? -1))) {
      bestScore.set(s.companyId, s);
    }
  }

  const finRows = ids.length > 0
    ? db.select().from(schema.financials).where(inArray(schema.financials.companyId, ids)).all()
    : [];
  const finByCompany = new Map<number, typeof finRows>();
  for (const f of finRows) {
    const arr = finByCompany.get(f.companyId) ?? [];
    arr.push(f);
    finByCompany.set(f.companyId, arr);
  }

  const pipelineRows = ids.length > 0
    ? db.select().from(schema.pipelineItems).where(inArray(schema.pipelineItems.companyId, ids)).all()
    : [];
  const stageByCompany = new Map(pipelineRows.map((p) => [p.companyId, p.stage]));

  let items: CompanyListItem[] = companies.map((c) => {
    const s = bestScore.get(c.id);
    const fins = finByCompany.get(c.id) ?? [];
    const merged: FinancialYear[] = mergeFinancialRows(fins);
    const latest = merged[0];
    const profit = latest ? profitEur(latest) : undefined;
    return {
      id: c.id,
      registryKey: c.registryKey,
      name: c.name,
      country: c.country,
      city: c.city,
      industryCode: c.industryCode,
      industryLabel: c.industryLabel,
      employeesCount: c.employeesCount,
      employeesMin: c.employeesMin,
      employeesMax: c.employeesMax,
      incorporated: c.incorporated,
      website: c.website,
      lastSyncedAt: c.lastSyncedAt,
      score: toScoreSummary(s),
      profitEur: profit?.value,
      profitYear: latest?.year,
      pipelineStage: stageByCompany.get(c.id),
    };
  });

  if (filters.minDealScore !== undefined) {
    items = items.filter((i) => (i.score?.dealScore ?? -1) >= (filters.minDealScore as number));
  }
  if (filters.status !== undefined) {
    items = items.filter((i) => i.score?.status === filters.status);
  }

  const sort = filters.sort ?? "dealScore";
  items.sort((a, b) => {
    switch (sort) {
      case "name":
        return a.name.localeCompare(b.name);
      case "employees":
        return (b.employeesCount ?? b.employeesMax ?? 0) - (a.employeesCount ?? a.employeesMax ?? 0);
      case "recent":
        return b.lastSyncedAt.localeCompare(a.lastSyncedAt);
      case "aq":
        return (b.score?.aq ?? -1) - (a.score?.aq ?? -1);
      case "cp":
        return (b.score?.cp ?? -1) - (a.score?.cp ?? -1);
      case "so":
        return (b.score?.so ?? -1) - (a.score?.so ?? -1);
      case "dc":
        return (b.score?.dc ?? -1) - (a.score?.dc ?? -1);
      default: {
        // Actionability order: healthy statuses first, DealScore within.
        const byStatus = statusRank(a.score) - statusRank(b.score);
        if (byStatus !== 0) return byStatus;
        return (b.score?.dealScore ?? -1) - (a.score?.dealScore ?? -1);
      }
    }
  });

  const offset = filters.offset ?? 0;
  const limit = filters.limit ?? 100;
  return { items: items.slice(offset, offset + limit), total: totalRow?.n ?? items.length };
}

export function getBundle(db: DB, companyId: number): CompanyBundle | undefined {
  const company = db.select().from(schema.companies).where(eq(schema.companies.id, companyId)).get();
  if (!company) return undefined;
  const officerRows = db
    .select()
    .from(schema.officers)
    .where(eq(schema.officers.companyId, companyId))
    .all();
  const financialRows = db
    .select()
    .from(schema.financials)
    .where(eq(schema.financials.companyId, companyId))
    .all();
  // Web-enrichment facts ride along (R-04): profile + AI grounding read them;
  // sync's own bundle loader already included them for scoring.
  const webSignalRows = db
    .select()
    .from(schema.webSignals)
    .where(eq(schema.webSignals.companyId, companyId))
    .all();
  // Patent matches + derived cohort stats (P1-06) ride along the same way so
  // profile scores and AI grounding see exactly what the scorer saw.
  const patentRows = db
    .select()
    .from(schema.patents)
    .where(eq(schema.patents.companyId, companyId))
    .all();
  return {
    company,
    officers: officerRows,
    financials: financialRows,
    webSignals: webSignalRows,
    patents: patentRows,
    cohort: computeCohortStats(db, company),
  };
}

export function getCompanyDetail(db: DB, companyId: number) {
  const bundle = getBundle(db, companyId);
  if (!bundle) return undefined;
  const scoreRows = db
    .select({
      id: schema.scores.id,
      thesisId: schema.scores.thesisId,
      thesisName: schema.theses.name,
      status: schema.scores.status,
      statusReason: schema.scores.statusReason,
      dealScore: schema.scores.dealScore,
      dealScoreRaw: schema.scores.dealScoreRaw,
      tier: schema.scores.tier,
      aq: schema.scores.aq,
      cp: schema.scores.cp,
      so: schema.scores.so,
      dc: schema.scores.dc,
      /** Full DealScoreResult (§7.5 evidence tree); null on legacy rows. */
      resultJson: schema.scores.resultJson,
      frameworkVersion: schema.scores.frameworkVersion,
      computedAt: schema.scores.computedAt,
    })
    .from(schema.scores)
    .leftJoin(schema.theses, eq(schema.scores.thesisId, schema.theses.id))
    .where(eq(schema.scores.companyId, companyId))
    .all();
  const docs = db
    .select()
    .from(schema.documents)
    .where(eq(schema.documents.companyId, companyId))
    .orderBy(desc(schema.documents.createdAt))
    .all();
  const pipeline = db
    .select()
    .from(schema.pipelineItems)
    .where(eq(schema.pipelineItems.companyId, companyId))
    .get();
  return { bundle, scores: scoreRows, docs, pipeline };
}

export function dashboardData(db: DB) {
  const companyCount = db.select({ n: sql<number>`count(*)` }).from(schema.companies).get()?.n ?? 0;
  const byCountry = db
    .select({ country: schema.companies.country, n: sql<number>`count(*)` })
    .from(schema.companies)
    .groupBy(schema.companies.country)
    .all();
  const thesesRows = db.select().from(schema.theses).all();
  const pipelineRows = db.select().from(schema.pipelineItems).all();
  const stageCounts: Record<string, number> = {};
  for (const p of pipelineRows) stageCounts[p.stage] = (stageCounts[p.stage] ?? 0) + 1;

  const alerts = db
    .select()
    .from(schema.alerts)
    .orderBy(desc(schema.alerts.createdAt))
    .limit(6)
    .all();
  const unreadAlerts =
    db.select({ n: sql<number>`count(*)` }).from(schema.alerts).where(eq(schema.alerts.read, false)).get()?.n ?? 0;

  const lastRun = db.select().from(schema.syncRuns).orderBy(desc(schema.syncRuns.id)).limit(1).get();

  const { items: topTargets } = listCompanies(db, { limit: 6, sort: "dealScore" });

  // Operating-rhythm data (P1-07): what changed since the operator last
  // cleared alerts, what awaits enrichment, and per-thesis ranked coverage.
  const newlyRanked = db
    .select()
    .from(schema.alerts)
    .where(and(eq(schema.alerts.read, false), eq(schema.alerts.type, "new_match")))
    .orderBy(desc(schema.alerts.createdAt))
    .limit(5)
    .all();
  const newlyRankedCount =
    db
      .select({ n: sql<number>`count(*)` })
      .from(schema.alerts)
      .where(and(eq(schema.alerts.read, false), eq(schema.alerts.type, "new_match")))
      .get()?.n ?? 0;
  const enrichQueueCount =
    db
      .select({ n: sql<number>`count(distinct ${schema.scores.companyId})` })
      .from(schema.scores)
      .where(eq(schema.scores.status, "enrich"))
      .get()?.n ?? 0;
  const rankedByThesis = Object.fromEntries(
    db
      .select({ thesisId: schema.scores.thesisId, n: sql<number>`count(*)` })
      .from(schema.scores)
      .where(eq(schema.scores.status, "ranked"))
      .groupBy(schema.scores.thesisId)
      .all()
      .map((r) => [r.thesisId, r.n]),
  ) as Record<number, number>;

  return {
    companyCount,
    byCountry,
    theses: thesesRows,
    stageCounts,
    pipelineCount: pipelineRows.length,
    alerts,
    unreadAlerts,
    lastRun,
    topTargets: topTargets.filter((t) => t.score?.dealScore != null),
    newlyRanked,
    newlyRankedCount,
    enrichQueueCount,
    rankedByThesis,
  };
}
