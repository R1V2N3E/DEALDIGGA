import { and, desc, eq, inArray, like, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { schema } from "@/db";
import { mergeFinancialRows, type CompanyBundle } from "./mappers";
import { profitEur } from "@/scoring";
import type { FinancialYear } from "@/lib/types";

/** Read-side queries shared by API routes and server components. */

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
  score?: {
    fit: number;
    sellability: number;
    confidence: number;
    composite: number;
  };
  profitEur?: number;
  profitYear?: number;
  profitIsEstimate?: boolean;
  pipelineStage?: string;
}

export interface CompanyListFilters {
  thesisId?: number;
  q?: string;
  country?: string;
  minComposite?: number;
  sort?: "composite" | "sellability" | "fit" | "confidence" | "name" | "employees" | "recent";
  limit?: number;
  offset?: number;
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
    if (!cur || s.composite > cur.composite) bestScore.set(s.companyId, s);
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
      score: s
        ? { fit: s.fit, sellability: s.sellability, confidence: s.confidence, composite: s.composite }
        : undefined,
      profitEur: profit?.value,
      profitYear: latest?.year,
      pipelineStage: stageByCompany.get(c.id),
    };
  });

  if (filters.minComposite !== undefined) {
    items = items.filter((i) => (i.score?.composite ?? 0) >= (filters.minComposite as number));
  }

  const sort = filters.sort ?? "composite";
  items.sort((a, b) => {
    switch (sort) {
      case "name":
        return a.name.localeCompare(b.name);
      case "employees":
        return (b.employeesCount ?? b.employeesMax ?? 0) - (a.employeesCount ?? a.employeesMax ?? 0);
      case "recent":
        return b.lastSyncedAt.localeCompare(a.lastSyncedAt);
      case "fit":
        return (b.score?.fit ?? -1) - (a.score?.fit ?? -1);
      case "sellability":
        return (b.score?.sellability ?? -1) - (a.score?.sellability ?? -1);
      case "confidence":
        return (b.score?.confidence ?? -1) - (a.score?.confidence ?? -1);
      default:
        return (b.score?.composite ?? -1) - (a.score?.composite ?? -1);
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
  return { company, officers: officerRows, financials: financialRows };
}

export function getCompanyDetail(db: DB, companyId: number) {
  const bundle = getBundle(db, companyId);
  if (!bundle) return undefined;
  const scoreRows = db
    .select({
      id: schema.scores.id,
      thesisId: schema.scores.thesisId,
      thesisName: schema.theses.name,
      fit: schema.scores.fit,
      sellability: schema.scores.sellability,
      confidence: schema.scores.confidence,
      composite: schema.scores.composite,
      signalsJson: schema.scores.signalsJson,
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

  const { items: topTargets } = listCompanies(db, { limit: 6, sort: "composite" });

  return {
    companyCount,
    byCountry,
    theses: thesesRows,
    stageCounts,
    pipelineCount: pipelineRows.length,
    alerts,
    unreadAlerts,
    lastRun,
    topTargets: topTargets.filter((t) => t.score !== undefined),
  };
}
