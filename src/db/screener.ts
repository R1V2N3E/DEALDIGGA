import { inArray, sql, type SQL } from "drizzle-orm";
import type { DB } from "@/db";
import { schema } from "@/db";
import { bundleToNormalized } from "./mappers";
import { estimateFinancials } from "@/scoring";
import { EUR_RATES } from "@/lib/fx";
import { NACE_DIVISIONS } from "@/lib/nace";
import {
  EMPLOYEE_BANDS,
  FACTOR_SORTS,
  OWNER_AGE_BANDS,
  PILLAR_SORTS,
  PROFIT_BANDS,
  type Band,
  type FacetOption,
  type ScreenerFacets,
  type ScreenerResponse,
  type ScreenerRow,
  type ScreenerScore,
  type ScreenerSortId,
  type ScreenerState,
} from "@/lib/screener-params";
import type { DealScoreResult, ScoreFlag, ScoreStatus, Tier } from "@/lib/types";

/**
 * Screener read model. Charter §3 S9 is binding here: filtering, sorting
 * and counting all execute in SQL — the client never filters the universe
 * in JS. One score row is picked per company (the selected thesis's row,
 * or the "healthiest" row across theses), then companies join their latest
 * financial year (EUR-approximated in SQL with the same rates as lib/fx)
 * and the oldest active officer's age.
 */

const STATUS_RANK = sql.raw(
  `CASE WHEN sc.status IS NULL THEN 6
        WHEN sc.status = 'ranked' THEN 0
        WHEN sc.status = 'enrich' THEN 1
        WHEN sc.status = 'stand_out_fail' THEN 2
        WHEN sc.status = 'disqualified' THEN 3
        WHEN sc.status = 'screened_out' THEN 4
        ELSE 5 END`,
);

const EMPLOYEES_EXPR = sql.raw(
  "COALESCE(c.employees_count, (c.employees_min + c.employees_max) / 2, c.employees_max, c.employees_min)",
);

/** Currency → EUR rate CASE, generated from the single source in lib/fx. */
const RATE_CASE = sql.raw(
  `CASE upper(f.currency) ${Object.entries(EUR_RATES)
    .map(([cur, rate]) => `WHEN '${cur}' THEN ${rate}`)
    .join(" ")} ELSE NULL END`,
);

function inList(values: readonly (string | number)[]): SQL {
  return sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  );
}

function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
}

/** WITH clause shared by every screener query. */
function withClause(state: ScreenerState, nowIso: string): SQL {
  const scoreSource =
    state.thesis !== undefined
      ? sql`SELECT s.* FROM scores s WHERE s.thesis_id = ${state.thesis}`
      : sql`SELECT * FROM (
          SELECT s.*, ROW_NUMBER() OVER (
            PARTITION BY s.company_id
            ORDER BY CASE WHEN s.status IS NULL THEN 6
                          WHEN s.status = 'ranked' THEN 0
                          WHEN s.status = 'enrich' THEN 1
                          WHEN s.status = 'stand_out_fail' THEN 2
                          WHEN s.status = 'disqualified' THEN 3
                          WHEN s.status = 'screened_out' THEN 4
                          ELSE 5 END,
                     s.deal_score DESC
          ) AS pick
          FROM scores s
        ) WHERE pick = 1`;

  return sql`WITH sc AS (${scoreSource}),
    fin AS (
      SELECT company_id, year, currency,
        revenue * rate AS revenue_eur,
        ebitda * rate AS ebitda_eur,
        CASE WHEN net_income IS NOT NULL THEN net_income * rate
             WHEN ebit IS NOT NULL THEN ebit * 0.72 * rate END AS profit_eur,
        CASE WHEN net_income IS NOT NULL THEN 'net income ' || year
             WHEN ebit IS NOT NULL THEN '~72% of EBIT ' || year || ' (tax-adjusted)' END AS profit_basis,
        CASE WHEN revenue IS NOT NULL AND revenue <> 0 AND net_income IS NOT NULL
             THEN net_income * 1.0 / revenue END AS margin,
        CASE WHEN total_assets IS NOT NULL AND total_assets <> 0 AND equity IS NOT NULL
             THEN equity * 1.0 / total_assets END AS equity_ratio
      FROM (
        SELECT f.*, ${RATE_CASE} AS rate,
          ROW_NUMBER() OVER (
            PARTITION BY f.company_id
            ORDER BY f.year DESC, (f.net_income IS NOT NULL) DESC, (f.revenue IS NOT NULL) DESC
          ) AS rn
        FROM financials f
      ) WHERE rn = 1
    ),
    own AS (
      SELECT company_id,
        MAX(CAST((julianday(${nowIso}) - julianday(printf('%04d-07-01', birth_year))) / 365.25 AS INTEGER)) AS owner_age
      FROM officers
      WHERE active = 1 AND birth_year IS NOT NULL AND birth_year >= 1900
      GROUP BY company_id
    )`;
}

const FROM_CLAUSE = sql.raw(`FROM companies c
  LEFT JOIN sc ON sc.company_id = c.id
  LEFT JOIN fin ON fin.company_id = c.id
  LEFT JOIN own ON own.company_id = c.id`);

/** One band's SQL condition over a numeric expression. */
function bandCondition(expr: SQL, band: Band): SQL {
  if (band.id === "unknown") return sql`${expr} IS NULL`;
  const parts: SQL[] = [];
  if (band.min !== undefined) parts.push(sql`${expr} >= ${band.min}`);
  if (band.max !== undefined) parts.push(sql`${expr} < ${band.max}`);
  if (parts.length === 0) return sql`${expr} IS NOT NULL`;
  return sql`(${sql.join(parts, sql` AND `)})`;
}

function bandFilter(expr: SQL, bands: Band[], selected: string[]): SQL | undefined {
  const chosen = bands.filter((b) => selected.includes(b.id));
  if (chosen.length === 0) return undefined;
  return sql`(${sql.join(chosen.map((b) => bandCondition(expr, b)), sql` OR `)})`;
}

/** CASE mapping a numeric expression to its band id (facet counting). */
function bandCase(expr: SQL, bands: Band[]): SQL {
  const whens = bands
    .filter((b) => b.id !== "unknown")
    .map((b) => sql`WHEN ${bandCondition(expr, b)} THEN ${b.id}`);
  return sql`CASE WHEN ${expr} IS NULL THEN 'unknown' ${sql.join(whens, sql` `)} ELSE 'unknown' END`;
}

const PROFIT_EXPR = sql.raw("fin.profit_eur");
const AGE_EXPR = sql.raw("own.owner_age");
const SECTOR_EXPR = sql.raw("COALESCE(substr(c.industry_code, 1, 2), 'unknown')");

/** Facet ids a WHERE clause can exclude (live counts, charter S5). */
type FacetId = "country" | "sector" | "status" | "tier" | "profit" | "age" | "emp" | "flag";

function whereClause(state: ScreenerState, exclude?: FacetId): SQL {
  const conds: SQL[] = [];
  if (state.q) {
    const p = likePattern(state.q);
    conds.push(sql`(c.name LIKE ${p} ESCAPE '\\' OR c.registry_key LIKE ${p} ESCAPE '\\')`);
  }
  if (state.countries.length > 0 && exclude !== "country") {
    conds.push(sql`c.country IN (${inList(state.countries)})`);
  }
  if (state.sectors.length > 0 && exclude !== "sector") {
    conds.push(sql`${SECTOR_EXPR} IN (${inList(state.sectors)})`);
  }
  if (state.statuses.length > 0 && exclude !== "status") {
    const named = state.statuses.filter((s) => s !== "unscored");
    const parts: SQL[] = [];
    if (named.length > 0) parts.push(sql`sc.status IN (${inList(named)})`);
    if (state.statuses.includes("unscored")) parts.push(sql`sc.status IS NULL`);
    conds.push(sql`(${sql.join(parts, sql` OR `)})`);
  }
  if (state.tiers.length > 0 && exclude !== "tier") {
    conds.push(sql`sc.tier IN (${inList(state.tiers)})`);
  }
  if (state.scoreMin !== undefined) conds.push(sql`sc.deal_score >= ${state.scoreMin}`);
  if (state.scoreMax !== undefined) conds.push(sql`sc.deal_score <= ${state.scoreMax}`);
  if (state.dcMin !== undefined) conds.push(sql`sc.dc >= ${state.dcMin}`);
  if (state.dcMax !== undefined) conds.push(sql`sc.dc <= ${state.dcMax}`);
  if (exclude !== "profit") {
    const f = bandFilter(PROFIT_EXPR, PROFIT_BANDS, state.profitBands);
    if (f) conds.push(f);
  }
  if (exclude !== "age") {
    const f = bandFilter(AGE_EXPR, OWNER_AGE_BANDS, state.ownerAgeBands);
    if (f) conds.push(f);
  }
  if (exclude !== "emp") {
    const f = bandFilter(EMPLOYEES_EXPR, EMPLOYEE_BANDS, state.empBands);
    if (f) conds.push(f);
  }
  if (state.flags.length > 0 && exclude !== "flag") {
    conds.push(
      sql`EXISTS (SELECT 1 FROM json_each(COALESCE(sc.flags_json, '[]')) jf WHERE jf.value ->> 'id' IN (${inList(state.flags)}))`,
    );
  }
  if (conds.length === 0) return sql`WHERE 1 = 1`;
  return sql`WHERE ${sql.join(conds, sql` AND `)}`;
}

function factorScoreExpr(signalId: string): SQL {
  return sql`(SELECT CAST(jx.value ->> 'score' AS REAL)
    FROM json_each(COALESCE(sc.result_json, '{"factors":[]}'), '$.factors') jx
    WHERE jx.value ->> 'signalId' = ${signalId} LIMIT 1)`;
}

function pillarScoreExpr(pillarId: string): SQL {
  return sql`(SELECT CAST(jp.value ->> 'score' AS REAL)
    FROM json_each(COALESCE(sc.result_json, '{"dimensions":[]}'), '$.dimensions') jd,
         json_each(jd.value, '$.pillars') jp
    WHERE jp.value ->> 'id' = ${pillarId} LIMIT 1)`;
}

function sortExpr(id: ScreenerSortId): SQL {
  const factor = FACTOR_SORTS[id];
  if (factor) return factorScoreExpr(factor);
  const pillar = PILLAR_SORTS[id];
  if (pillar) return pillarScoreExpr(pillar);
  switch (id) {
    case "name": return sql.raw("c.name COLLATE NOCASE");
    case "country": return sql.raw("c.country");
    case "region": return sql.raw("COALESCE(c.region, c.city) COLLATE NOCASE");
    case "industry": return sql.raw("c.industry_code");
    case "employees": return EMPLOYEES_EXPR;
    case "dealScore": return sql.raw("sc.deal_score");
    case "raw": return sql.raw("sc.deal_score_raw");
    case "status": return STATUS_RANK;
    case "aq": return sql.raw("sc.aq");
    case "cp": return sql.raw("sc.cp");
    case "so": return sql.raw("sc.so");
    case "dc": return sql.raw("sc.dc");
    case "profit": return PROFIT_EXPR;
    case "revenue": return sql.raw("fin.revenue_eur");
    case "ebitda": return sql.raw("fin.ebitda_eur");
    case "margin": return sql.raw("fin.margin");
    case "equityRatio": return sql.raw("fin.equity_ratio");
    case "flags": return sql.raw("json_array_length(COALESCE(sc.flags_json, '[]'))");
    case "ownerAge": return AGE_EXPR;
    case "tenure": return sql.raw("c.incorporated");
    case "recent": return sql.raw("c.last_synced_at");
    default: return sql.raw("sc.deal_score");
  }
}

function orderClause(state: ScreenerState): SQL {
  const expr = sortExpr(state.sort);
  const dir = state.dir === "asc" ? sql.raw("ASC") : sql.raw("DESC");
  // (expr IS NULL) first: missing values sort last in either direction (§4.5 "—").
  return sql`ORDER BY (${expr} IS NULL) ASC, ${expr} ${dir}, c.name COLLATE NOCASE ASC, c.id ASC`;
}

// ------------------------------------------------------------- page rows

interface PageRow {
  id: number;
  score_id: number | null;
  fin_year: number | null;
  fin_currency: string | null;
  revenue_eur: number | null;
  ebitda_eur: number | null;
  profit_eur: number | null;
  profit_basis: string | null;
  margin: number | null;
  equity_ratio: number | null;
  owner_age: number | null;
}

type ScoreRow = typeof schema.scores.$inferSelect;

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** Map a picked scores row to the API score payload; legacy rows → undefined. */
function toScreenerScore(s: ScoreRow | undefined): ScreenerScore | undefined {
  if (!s || !s.status) return undefined;
  const result = parseJson<DealScoreResult | null>(s.resultJson, null);
  const flags = result?.flags ?? parseJson<ScoreFlag[]>(s.flagsJson, []);
  const dims =
    result?.dimensions.map((d) => ({
      id: d.id,
      label: d.label,
      score: d.score ?? null,
      confidence: d.confidence,
    })) ??
    ([
      { id: "aq", label: "AcquisitionQuality", score: s.aq, confidence: s.dc },
      { id: "cp", label: "CloseProbability", score: s.cp, confidence: s.dc },
      { id: "so", label: "StandOutQuality", score: s.so, confidence: s.dc },
    ] as ScreenerScore["dims"]);
  const pillars =
    result?.dimensions.flatMap((d) =>
      d.pillars.map((p) => ({
        id: p.id,
        label: p.label,
        dimension: d.id,
        score: p.score ?? null,
        effectiveWeight: p.effectiveWeight,
        confidence: p.confidence,
        factorIds: p.factorIds,
      })),
    ) ?? [];
  // Trim raw factor inputs from list payloads; the popover renders the rest.
  const factors = (result?.factors ?? []).map((f) => ({ ...f, inputs: {} }));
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
    flags,
    computedAt: s.computedAt,
    dims,
    pillars,
    factors,
  };
}

export function getWatchlist(db: DB): number[] {
  const row = db
    .select()
    .from(schema.settings)
    .where(sql`${schema.settings.key} = 'watchlist'`)
    .get();
  const ids = parseJson<unknown>(row?.value ?? null, []);
  return Array.isArray(ids) ? ids.filter((n): n is number => typeof n === "number") : [];
}

export function setWatchlist(db: DB, ids: number[]): void {
  const value = JSON.stringify([...new Set(ids)].sort((a, b) => a - b));
  db.insert(schema.settings)
    .values({ key: "watchlist", value })
    .onConflictDoUpdate({ target: schema.settings.key, set: { value } })
    .run();
}

/**
 * The picked score row per company (selected thesis, or healthiest across
 * theses) — shared with the export route so exports match the screen.
 */
export function pickScoreRows(db: DB, companyIds: number[], thesisId?: number): Map<number, ScoreRow> {
  if (companyIds.length === 0) return new Map();
  const rows =
    thesisId !== undefined
      ? db
          .select()
          .from(schema.scores)
          .where(sql`${schema.scores.thesisId} = ${thesisId} AND ${schema.scores.companyId} IN (${inList(companyIds)})`)
          .all()
      : (db.all(
          sql`SELECT * FROM (
            SELECT s.*, ROW_NUMBER() OVER (
              PARTITION BY s.company_id
              ORDER BY CASE WHEN s.status IS NULL THEN 6
                            WHEN s.status = 'ranked' THEN 0
                            WHEN s.status = 'enrich' THEN 1
                            WHEN s.status = 'stand_out_fail' THEN 2
                            WHEN s.status = 'disqualified' THEN 3
                            WHEN s.status = 'screened_out' THEN 4
                            ELSE 5 END,
                       s.deal_score DESC
            ) AS pick FROM scores s WHERE s.company_id IN (${inList(companyIds)})
          ) WHERE pick = 1`,
        ) as Record<string, unknown>[]).map(rawScoreRow);
  return new Map(rows.map((r) => [r.companyId, r]));
}

/** Snake_case raw row → drizzle-shaped ScoreRow (raw window query path). */
function rawScoreRow(r: Record<string, unknown>): ScoreRow {
  return {
    id: r.id as number,
    companyId: r.company_id as number,
    thesisId: r.thesis_id as number,
    fit: r.fit as number | null,
    sellability: r.sellability as number | null,
    confidence: r.confidence as number | null,
    composite: r.composite as number | null,
    signalsJson: r.signals_json as string | null,
    aq: r.aq as number | null,
    cp: r.cp as number | null,
    so: r.so as number | null,
    dc: r.dc as number | null,
    dealScore: r.deal_score as number | null,
    dealScoreRaw: r.deal_score_raw as number | null,
    tier: r.tier as string | null,
    status: r.status as string | null,
    statusReason: r.status_reason as string | null,
    flagsJson: r.flags_json as string | null,
    resultJson: r.result_json as string | null,
    frameworkVersion: r.framework_version as string | null,
    thesisVersion: r.thesis_version as string | null,
    computedAt: r.computed_at as string,
  };
}

// ----------------------------------------------------------------- facets

function facetQuery(db: DB, withSql: SQL, state: ScreenerState, facet: FacetId): FacetOption[] {
  const where = whereClause(state, facet);
  if (facet === "flag") {
    const rows = db.all(sql`${withSql}
      SELECT jf.value ->> 'id' AS value,
             MAX(jf.value ->> 'label') AS label,
             MAX(jf.value ->> 'severity') AS severity,
             count(*) AS n
      ${FROM_CLAUSE}
      JOIN json_each(COALESCE(sc.flags_json, '[]')) jf
      ${where}
      GROUP BY value
      ORDER BY CASE MAX(jf.value ->> 'severity') WHEN 'gate' THEN 0 WHEN 'cap' THEN 1 ELSE 2 END, n DESC`) as {
      value: string;
      label: string | null;
      severity: string | null;
      n: number;
    }[];
    return rows.map((r) => ({
      value: r.value,
      count: r.n,
      label: r.label ?? r.value,
      severity: r.severity ?? undefined,
    }));
  }
  const groupExpr =
    facet === "country" ? sql.raw("c.country")
    : facet === "sector" ? SECTOR_EXPR
    : facet === "status" ? sql.raw("COALESCE(sc.status, 'unscored')")
    : facet === "tier" ? sql.raw("sc.tier")
    : facet === "profit" ? bandCase(PROFIT_EXPR, PROFIT_BANDS)
    : facet === "age" ? bandCase(AGE_EXPR, OWNER_AGE_BANDS)
    : bandCase(EMPLOYEES_EXPR, EMPLOYEE_BANDS);
  const extraWhere = facet === "tier" ? sql` AND sc.tier IS NOT NULL` : sql``;
  const rows = db.all(sql`${withSql}
    SELECT ${groupExpr} AS value, count(*) AS n
    ${FROM_CLAUSE}
    ${where}${extraWhere}
    GROUP BY value
    ORDER BY n DESC, value ASC`) as { value: string | null; n: number }[];
  const options = rows
    .filter((r) => r.value !== null)
    .map((r) => ({ value: String(r.value), count: r.n }) as FacetOption);
  if (facet === "sector") {
    for (const o of options) o.label = NACE_DIVISIONS[o.value] ?? (o.value === "unknown" ? "No industry code" : `Division ${o.value}`);
  }
  return options;
}

// ------------------------------------------------------------------ main

export interface ScreenQuery {
  state: ScreenerState;
  limit: number;
  offset: number;
  withFacets?: boolean;
  /** Injectable clock for deterministic tests (owner-age math). */
  now?: Date;
}

export function screenCompanies(db: DB, query: ScreenQuery): ScreenerResponse {
  const { state } = query;
  const limit = Math.min(Math.max(1, query.limit), 200);
  const offset = Math.max(0, query.offset);
  const nowIso = (query.now ?? new Date()).toISOString();
  const withSql = withClause(state, nowIso);
  const where = whereClause(state);

  const totalRow = db.get(
    sql`${withSql} SELECT count(*) AS n ${FROM_CLAUSE} ${where}`,
  ) as { n: number } | undefined;
  const total = totalRow?.n ?? 0;

  const pageRows = db.all(sql`${withSql}
    SELECT c.id AS id, sc.id AS score_id,
           fin.year AS fin_year, fin.currency AS fin_currency,
           fin.revenue_eur, fin.ebitda_eur, fin.profit_eur, fin.profit_basis,
           fin.margin, fin.equity_ratio,
           own.owner_age
    ${FROM_CLAUSE}
    ${where}
    ${orderClause(state)}
    LIMIT ${limit} OFFSET ${offset}`) as unknown as PageRow[];

  const ids = pageRows.map((r) => r.id);
  const companies =
    ids.length > 0
      ? db.select().from(schema.companies).where(inArray(schema.companies.id, ids)).all()
      : [];
  const companyById = new Map(companies.map((c) => [c.id, c]));

  const scoreIds = pageRows.map((r) => r.score_id).filter((x): x is number => x !== null);
  const scoreRows =
    scoreIds.length > 0
      ? db.select().from(schema.scores).where(inArray(schema.scores.id, scoreIds)).all()
      : [];
  const scoreById = new Map(scoreRows.map((s) => [s.id, s]));

  const pipelineRows =
    ids.length > 0
      ? db.select().from(schema.pipelineItems).where(inArray(schema.pipelineItems.companyId, ids)).all()
      : [];
  const stageByCompany = new Map(pipelineRows.map((p) => [p.companyId, p.stage]));
  const watchlist = new Set(getWatchlist(db));

  const items: ScreenerRow[] = pageRows.flatMap((r) => {
    const c = companyById.get(r.id);
    if (!c) return [];
    const score = toScreenerScore(r.score_id !== null ? scoreById.get(r.score_id) : undefined);
    const fin =
      r.fin_year !== null
        ? {
            year: r.fin_year,
            currency: r.fin_currency ?? "EUR",
            revenueEur: r.revenue_eur,
            ebitdaEur: r.ebitda_eur,
            profitEur: r.profit_eur,
            profitBasis: r.profit_basis,
            margin: r.margin,
            equityRatio: r.equity_ratio,
          }
        : undefined;
    // Benchmark estimate only where no filed accounts exist (profile parity).
    const estimate = fin
      ? undefined
      : estimateFinancials(bundleToNormalized({ company: c, officers: [], financials: [] }));
    return [
      {
        id: c.id,
        registryKey: c.registryKey,
        name: c.name,
        country: c.country,
        city: c.city,
        region: c.region,
        industryCode: c.industryCode,
        industryLabel: c.industryLabel,
        employeesCount: c.employeesCount,
        employeesMin: c.employeesMin,
        employeesMax: c.employeesMax,
        incorporated: c.incorporated,
        website: c.website,
        lastSyncedAt: c.lastSyncedAt,
        ownerAge: r.owner_age,
        pipelineStage: stageByCompany.get(c.id),
        watched: watchlist.has(c.id) || undefined,
        score,
        fin,
        estimate: estimate ?? undefined,
      },
    ];
  });

  let facets: ScreenerFacets | undefined;
  if (query.withFacets) {
    facets = {
      country: facetQuery(db, withSql, state, "country"),
      sector: facetQuery(db, withSql, state, "sector"),
      status: facetQuery(db, withSql, state, "status"),
      tier: facetQuery(db, withSql, state, "tier"),
      profit: facetQuery(db, withSql, state, "profit"),
      age: facetQuery(db, withSql, state, "age"),
      emp: facetQuery(db, withSql, state, "emp"),
      flag: facetQuery(db, withSql, state, "flag"),
    };
  }

  return { total, offset, items, facets };
}
