import { and, desc, eq, inArray, like, or } from "drizzle-orm";
import { z } from "zod";
import { nowIso, schema } from "@/db";
import { getBundle } from "@/db/queries";
import { bundleToNormalized, thesisToBuyBox } from "@/db/mappers";
import { getWatchlist, screenCompanies, setWatchlist } from "@/db/screener";
import { enrichCompany, rescoreCompany, runScan } from "@/connectors/sync";
import { persistCompany } from "@/connectors/persist";
import {
  fetchRegistryCompany,
  REGISTRY_SEARCH_SOURCES,
  searchRegistriesByName,
  type RegistryCandidate,
  type RegistrySourceOutcome,
} from "@/connectors/registry-search";
import { discoverCompanies, type DiscoverySourceOutcome } from "@/connectors/discovery";
import {
  DEFAULT_STATE,
  EMPLOYEE_BANDS,
  OWNER_AGE_BANDS,
  PROFIT_BANDS,
  type ScreenerRow,
  type ScreenerSortId,
  type ScreenerState,
} from "@/lib/screener-params";
import { STAGE_LABELS, STAGE_ORDER, stageChangeGuard, stageReasonNote, type StageId } from "@/lib/pipeline-stages";
import type { DealScoreResult, Provenance } from "@/lib/types";
import type { AiToolSpec } from "../types";
import { extractFacts, scoreForPrompt } from "../context";
import { generateDossier, generateLetter } from "../features";
import type {
  AgentActTool,
  AgentReadTool,
  AgentTool,
  AgentToolContext,
  AgentToolResult,
  EvidenceRef,
  ToolDisplay,
} from "./types";

/**
 * Platform tool registry (R-08). READ tools run freely inside the agent
 * loop; ACT tools mutate state and are therefore NEVER executed by the loop —
 * the loop emits a typed ProposedAction and only executeConfirmedAction
 * (src/ai/agent/runs.ts) may call their execute(), after explicit human
 * confirmation per the R-02 confirmation matrix.
 *
 * Tools reach other domains only through their exported functions
 * (src/db/**, src/ai/features.ts, src/connectors/sync.ts) — no registry
 * fetches, no deep imports.
 */

// --------------------------------------------------------------- helpers

/** Registry source implied by a registryKey prefix (matches connector ids). */
export function sourceFromRegistryKey(registryKey: string): string {
  const prefix = registryKey.split(":")[0];
  switch (prefix) {
    case "NO": return "brreg";
    case "FR": return "recherche-entreprises";
    case "DK": return "cvrapi";
    case "DE": return "de-handelsregister";
    case "LEI": return "gleif";
    default: return "registry";
  }
}

function companyRef(tool: string, row: {
  id: number; registryKey: string; name: string; lastSyncedAt: string;
}): EvidenceRef {
  return {
    tool,
    kind: "company",
    label: row.name,
    companyId: row.id,
    registryKey: row.registryKey,
    source: sourceFromRegistryKey(row.registryKey),
    fetchedAt: row.lastSyncedAt,
  };
}

function bandEnum(bands: { id: string }[]) {
  return z.enum(bands.map((b) => b.id) as [string, ...string[]]);
}

const STAGE_ENUM = z.enum(STAGE_ORDER);

/** Compact screener row for prompts: identity + score + key filters. */
function compactRow(r: ScreenerRow) {
  return {
    companyId: r.id,
    registryKey: r.registryKey,
    name: r.name,
    country: r.country,
    city: r.city ?? undefined,
    industry: r.industryLabel ?? r.industryCode ?? undefined,
    employees:
      r.employeesCount ??
      (r.employeesMin !== null || r.employeesMax !== null
        ? `${r.employeesMin ?? "?"}–${r.employeesMax ?? "?"}`
        : undefined),
    ownerAge: r.ownerAge ?? undefined,
    profitEur: r.fin?.profitEur ?? undefined,
    profitBasis: r.fin?.profitBasis ?? undefined,
    status: r.score?.status ?? "unscored",
    dealScore: r.score?.dealScore ?? undefined,
    tier: r.score?.tier ?? undefined,
    dataConfidence: r.score?.dc ?? undefined,
    flags: r.score?.flags.map((f) => `${f.severity}:${f.id}`) ?? [],
    pipelineStage: r.pipelineStage,
    watched: r.watched ?? false,
  };
}

// ------------------------------------------------------------- READ tools

const screenArgs = z.object({
  q: z.string().max(120).optional().describe("Free-text match on company name or registry key"),
  countries: z.array(z.string().length(2)).optional().describe("ISO-3166 alpha-2, e.g. NO, FR, DE, DK"),
  sectors: z.array(z.string().regex(/^\d{2}$/)).optional().describe("NACE 2-digit division prefixes, e.g. '43'"),
  statuses: z
    .array(z.enum(["ranked", "enrich", "stand_out_fail", "disqualified", "screened_out", "unscored"]))
    .optional(),
  tiers: z.array(z.enum(["A", "B", "C", "D"])).optional(),
  scoreMin: z.number().min(0).max(100).optional(),
  scoreMax: z.number().min(0).max(100).optional(),
  dcMin: z.number().min(0).max(1).optional().describe("Minimum DataConfidence"),
  dcMax: z.number().min(0).max(1).optional(),
  profitBands: z.array(bandEnum(PROFIT_BANDS)).optional(),
  ownerAgeBands: z.array(bandEnum(OWNER_AGE_BANDS)).optional(),
  empBands: z.array(bandEnum(EMPLOYEE_BANDS)).optional(),
  thesisId: z.number().int().positive().optional().describe("Score under this thesis; omit for best score across theses"),
  sort: z
    .enum(["dealScore", "dc", "aq", "cp", "so", "ownerAge", "profit", "employees", "name", "recent"])
    .optional(),
  dir: z.enum(["asc", "desc"]).optional(),
  limit: z.number().int().min(1).max(50).optional(),
});
export type ScreenArgs = z.infer<typeof screenArgs>;

/** Build a canonical ScreenerState from tool args (same engine as the UI). */
export function screenStateFromArgs(args: ScreenArgs): ScreenerState {
  return {
    ...DEFAULT_STATE,
    thesis: args.thesisId,
    q: args.q ?? "",
    countries: args.countries?.map((c) => c.toUpperCase()) ?? [],
    sectors: args.sectors ?? [],
    statuses: args.statuses ?? [],
    tiers: args.tiers ?? [],
    scoreMin: args.scoreMin,
    scoreMax: args.scoreMax,
    dcMin: args.dcMin,
    dcMax: args.dcMax,
    profitBands: args.profitBands ?? [],
    ownerAgeBands: args.ownerAgeBands ?? [],
    empBands: args.empBands ?? [],
    sort: (args.sort ?? "dealScore") as ScreenerSortId,
    dir: args.dir ?? "desc",
  };
}

const screenCompaniesTool: AgentReadTool<ScreenArgs> = {
  kind: "read",
  name: "screen_companies",
  description:
    "Screen/filter the ingested company universe (same SQL engine as the screener UI). " +
    "Returns matching companies with DealScore, tier, DataConfidence, flags and financial basis. " +
    "All filters optional; results are real registry-ingested records only.",
  schema: screenArgs,
  run(ctx, args): AgentToolResult {
    const state = screenStateFromArgs(args);
    const limit = args.limit ?? 15;
    const res = screenCompanies(ctx.db, { state, limit, offset: 0, now: ctx.now });
    const rows = res.items.map(compactRow);
    return {
      data: { total: res.total, returned: rows.length, rows },
      evidence: res.items.map((r) => companyRef("screen_companies", r)),
      summary: `Screened companies: ${res.total} match${res.total === 1 ? "" : "es"}, returned ${rows.length}`,
    };
  },
};

const searchArgs = z.object({
  query: z.string().min(1).max(120).describe("Company name fragment, registry key or registry id"),
  limit: z.number().int().min(1).max(25).optional(),
});
type SearchArgs = z.infer<typeof searchArgs>;

const searchCompaniesTool: AgentReadTool<SearchArgs> = {
  kind: "read",
  name: "search_companies",
  description: "Fuzzy company lookup by name or registry key/id. Use to resolve a company mentioned by name to its companyId.",
  schema: searchArgs,
  run(ctx, args): AgentToolResult {
    const p = `%${args.query.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    const rows = ctx.db
      .select()
      .from(schema.companies)
      .where(
        or(
          like(schema.companies.name, p),
          like(schema.companies.registryKey, p),
          like(schema.companies.registryId, p),
        ),
      )
      .limit(args.limit ?? 10)
      .all();
    // Rank prefix/early matches first (same spirit as the palette search).
    const q = args.query.toLowerCase();
    rows.sort((a, b) => a.name.toLowerCase().indexOf(q) - b.name.toLowerCase().indexOf(q));
    return {
      data: rows.map((c) => ({
        companyId: c.id,
        registryKey: c.registryKey,
        name: c.name,
        country: c.country,
        city: c.city ?? undefined,
        industry: c.industryLabel ?? undefined,
        status: c.status ?? undefined,
      })),
      evidence: rows.map((c) => companyRef("search_companies", c)),
      summary:
        rows.length > 0
          ? `Found ${rows.length} compan${rows.length === 1 ? "y" : "ies"} matching "${args.query}"`
          : `No companies match "${args.query}"`,
    };
  },
};

const profileArgs = z.object({
  companyId: z.number().int().positive(),
  thesisId: z.number().int().positive().optional().describe("Include the full evidence view of this thesis's score"),
});
type ProfileArgs = z.infer<typeof profileArgs>;

const companyProfileTool: AgentReadTool<ProfileArgs> = {
  kind: "read",
  name: "get_company_profile",
  description:
    "Load one company's full stored profile: registry facts, officers (role + approximate age), " +
    "financial years, web signals, score results with evidence, pipeline stage and generated documents (metadata).",
  schema: profileArgs,
  run(ctx, args): AgentToolResult {
    const bundle = getBundle(ctx.db, args.companyId);
    if (!bundle) {
      return { data: { error: `No company with id ${args.companyId}` }, evidence: [], summary: `Company ${args.companyId} not found` };
    }
    const nc = bundleToNormalized(bundle);
    const facts = extractFacts(nc, ctx.now);

    const scoreRows = ctx.db
      .select({
        thesisId: schema.scores.thesisId,
        thesisName: schema.theses.name,
        status: schema.scores.status,
        statusReason: schema.scores.statusReason,
        dealScore: schema.scores.dealScore,
        tier: schema.scores.tier,
        dc: schema.scores.dc,
        resultJson: schema.scores.resultJson,
        computedAt: schema.scores.computedAt,
      })
      .from(schema.scores)
      .leftJoin(schema.theses, eq(schema.scores.thesisId, schema.theses.id))
      .where(eq(schema.scores.companyId, args.companyId))
      .all()
      .filter((s) => s.status !== null);

    const detailFor = args.thesisId ?? scoreRows.slice().sort((a, b) => (b.dealScore ?? -1) - (a.dealScore ?? -1))[0]?.thesisId;
    const scores = scoreRows.map((s) => {
      let view: ReturnType<typeof scoreForPrompt> | undefined;
      if (s.thesisId === detailFor && s.resultJson) {
        try {
          view = scoreForPrompt(JSON.parse(s.resultJson) as DealScoreResult);
        } catch {
          view = undefined;
        }
      }
      return {
        thesisId: s.thesisId,
        thesisName: s.thesisName ?? undefined,
        status: s.status,
        statusReason: s.statusReason ?? undefined,
        dealScore: s.dealScore ?? undefined,
        tier: s.tier ?? undefined,
        dataConfidence: s.dc ?? undefined,
        computedAt: s.computedAt,
        evidence: view,
      };
    });

    const pipelineRow = ctx.db
      .select()
      .from(schema.pipelineItems)
      .where(eq(schema.pipelineItems.companyId, args.companyId))
      .get();
    const redacted: string[] = [];
    let pipeline: Record<string, unknown> | undefined;
    if (pipelineRow) {
      pipeline = {
        pipelineItemId: pipelineRow.id,
        stage: pipelineRow.stage,
        thesisId: pipelineRow.thesisId ?? undefined,
        updatedAt: pipelineRow.updatedAt,
      };
      // §6.3: deal notes and valuations are confidential-class.
      if (ctx.egressAllowed) {
        pipeline.notes = pipelineRow.notes ?? undefined;
        pipeline.valuationJson = pipelineRow.valuationJson ?? undefined;
      } else if (pipelineRow.notes || pipelineRow.valuationJson) {
        redacted.push("pipeline notes/valuation (confidential — egress gate off)");
      }
    }

    // Stored dossier/letter content is confidential (§6.3): metadata only.
    const docs = ctx.db
      .select({
        id: schema.documents.id,
        kind: schema.documents.kind,
        provider: schema.documents.provider,
        createdAt: schema.documents.createdAt,
      })
      .from(schema.documents)
      .where(eq(schema.documents.companyId, args.companyId))
      .orderBy(desc(schema.documents.createdAt))
      .all();

    const provMap = ((): Record<string, Provenance> => {
      try {
        return JSON.parse(bundle.company.provJson) as Record<string, Provenance>;
      } catch {
        return {};
      }
    })();
    const nameProv = provMap.name;
    const evidence: EvidenceRef[] = [
      {
        ...companyRef("get_company_profile", bundle.company),
        source: nameProv?.source ?? sourceFromRegistryKey(bundle.company.registryKey),
        ref: nameProv?.ref ?? bundle.company.registryUrl ?? undefined,
        fetchedAt: nameProv?.fetchedAt ?? bundle.company.lastSyncedAt,
      },
      ...scores.map((s) => ({
        tool: "get_company_profile",
        kind: "score" as const,
        label: `Score for ${bundle.company.name}${s.thesisName ? ` under "${s.thesisName}"` : ""}: ${s.status}${s.dealScore !== undefined ? ` ${s.dealScore}` : ""}`,
        companyId: bundle.company.id,
        fetchedAt: s.computedAt,
      })),
    ];

    return {
      data: { facts, scores, pipeline, documents: docs },
      evidence,
      summary: `Loaded profile of ${bundle.company.name} (${bundle.company.registryKey})`,
      redacted: redacted.length > 0 ? redacted : undefined,
    };
  },
};

const alertsArgs = z.object({
  unreadOnly: z.boolean().optional(),
  limit: z.number().int().min(1).max(50).optional(),
});
type AlertsArgs = z.infer<typeof alertsArgs>;

const listAlertsTool: AgentReadTool<AlertsArgs> = {
  kind: "read",
  name: "list_alerts",
  description: "List watchtower alerts (new matches, score changes, sync events), newest first.",
  schema: alertsArgs,
  run(ctx, args): AgentToolResult {
    const rows = ctx.db
      .select()
      .from(schema.alerts)
      .where(args.unreadOnly ? eq(schema.alerts.read, false) : undefined)
      .orderBy(desc(schema.alerts.createdAt))
      .limit(args.limit ?? 20)
      .all();
    return {
      data: rows.map((a) => ({
        id: a.id,
        type: a.type,
        title: a.title,
        body: a.body ?? undefined,
        companyId: a.companyId ?? undefined,
        thesisId: a.thesisId ?? undefined,
        read: a.read,
        createdAt: a.createdAt,
      })),
      evidence: rows.map((a) => ({
        tool: "list_alerts",
        kind: "alert" as const,
        label: a.title,
        companyId: a.companyId ?? undefined,
        fetchedAt: a.createdAt,
      })),
      summary: `Listed ${rows.length} alert${rows.length === 1 ? "" : "s"}${args.unreadOnly ? " (unread)" : ""}`,
    };
  },
};

const listThesesTool: AgentReadTool<Record<string, never>> = {
  kind: "read",
  name: "list_theses",
  description: "List the buy-box theses (acquisition criteria sets). Parameters are confidential and only included when the operator enabled confidential egress.",
  schema: z.object({}),
  run(ctx): AgentToolResult {
    const rows = ctx.db.select().from(schema.theses).all();
    const redacted: string[] = [];
    const data = rows.map((t) => {
      const base = {
        thesisId: t.id,
        name: t.name,
        description: t.description ?? undefined,
        active: t.active,
        updatedAt: t.updatedAt,
      };
      // §6.3: buy-box parameters are confidential-class.
      if (ctx.egressAllowed) return { ...base, buyBox: thesisToBuyBox(t) };
      return base;
    });
    if (!ctx.egressAllowed && rows.length > 0) {
      redacted.push("buy-box parameters (confidential — egress gate off)");
    }
    return {
      data,
      evidence: rows.map((t) => ({
        tool: "list_theses",
        kind: "thesis" as const,
        label: `Thesis "${t.name}"`,
        fetchedAt: t.updatedAt,
      })),
      summary: `Listed ${rows.length} thes${rows.length === 1 ? "is" : "es"}`,
      redacted: redacted.length > 0 ? redacted : undefined,
    };
  },
};

const pipelineArgs = z.object({
  stage: STAGE_ENUM.optional(),
});
type PipelineArgs = z.infer<typeof pipelineArgs>;

const listPipelineTool: AgentReadTool<PipelineArgs> = {
  kind: "read",
  name: "list_pipeline",
  description: "List deals in the pipeline CRM with their stage. Deal notes and valuations are confidential and only included when the operator enabled confidential egress.",
  schema: pipelineArgs,
  run(ctx, args): AgentToolResult {
    const rows = ctx.db
      .select({
        id: schema.pipelineItems.id,
        companyId: schema.pipelineItems.companyId,
        thesisId: schema.pipelineItems.thesisId,
        stage: schema.pipelineItems.stage,
        notes: schema.pipelineItems.notes,
        valuationJson: schema.pipelineItems.valuationJson,
        updatedAt: schema.pipelineItems.updatedAt,
        companyName: schema.companies.name,
        registryKey: schema.companies.registryKey,
        country: schema.companies.country,
        lastSyncedAt: schema.companies.lastSyncedAt,
      })
      .from(schema.pipelineItems)
      .innerJoin(schema.companies, eq(schema.pipelineItems.companyId, schema.companies.id))
      .where(args.stage ? eq(schema.pipelineItems.stage, args.stage) : undefined)
      .orderBy(desc(schema.pipelineItems.updatedAt))
      .all();
    const redacted: string[] = [];
    const data = rows.map((r) => {
      const base = {
        pipelineItemId: r.id,
        companyId: r.companyId,
        company: r.companyName,
        registryKey: r.registryKey,
        country: r.country,
        stage: r.stage,
        stageLabel: STAGE_LABELS[r.stage as StageId] ?? r.stage,
        thesisId: r.thesisId ?? undefined,
        updatedAt: r.updatedAt,
      };
      if (ctx.egressAllowed) {
        return { ...base, notes: r.notes ?? undefined, valuationJson: r.valuationJson ?? undefined };
      }
      return base;
    });
    if (!ctx.egressAllowed && rows.some((r) => r.notes || r.valuationJson)) {
      redacted.push("deal notes/valuations (confidential — egress gate off)");
    }
    return {
      data,
      evidence: rows.map((r) => ({
        tool: "list_pipeline",
        kind: "deal" as const,
        label: `${r.companyName} — ${STAGE_LABELS[r.stage as StageId] ?? r.stage}`,
        companyId: r.companyId,
        registryKey: r.registryKey,
        fetchedAt: r.updatedAt,
      })),
      summary: `Listed ${rows.length} pipeline deal${rows.length === 1 ? "" : "s"}${args.stage ? ` in ${args.stage}` : ""}`,
      redacted: redacted.length > 0 ? redacted : undefined,
    };
  },
};

/** Live candidate + local-db state: new (undefined) or already-ingested. */
type AnnotatedCandidate = RegistryCandidate & { alreadyIngestedCompanyId?: number };

/**
 * Dedupe live candidates against the local database: exact registryKey
 * match, plus LEI cross-match for GLEIF candidates (a company ingested from
 * its issuing register stores its LEI when GLEIF knows it).
 */
function annotateWithLocalDb(
  ctx: AgentToolContext,
  candidates: RegistryCandidate[],
): AnnotatedCandidate[] {
  if (candidates.length === 0) return [];
  const keys = candidates.map((c) => c.registryKey);
  const leis = candidates
    .filter((c) => c.registryKey.startsWith("LEI:"))
    .map((c) => c.registryKey.slice("LEI:".length));
  const rows = ctx.db
    .select({
      id: schema.companies.id,
      registryKey: schema.companies.registryKey,
      lei: schema.companies.lei,
    })
    .from(schema.companies)
    .where(
      leis.length > 0
        ? or(inArray(schema.companies.registryKey, keys), inArray(schema.companies.lei, leis))
        : inArray(schema.companies.registryKey, keys),
    )
    .all();
  const byKey = new Map(rows.map((c) => [c.registryKey, c.id]));
  const byLei = new Map(rows.filter((c) => c.lei !== null).map((c) => [c.lei as string, c.id]));
  return candidates.map((c) => ({
    ...c,
    alreadyIngestedCompanyId:
      byKey.get(c.registryKey) ??
      (c.registryKey.startsWith("LEI:") ? byLei.get(c.registryKey.slice("LEI:".length)) : undefined),
  }));
}

/**
 * Render payload for live registry results (R-11 source marking): the UI
 * applies the unmistakable LIVE treatment to exactly this display kind.
 */
function liveCandidatesDisplay(
  title: string,
  query: string,
  candidates: AnnotatedCandidate[],
  sources: (RegistrySourceOutcome | DiscoverySourceOutcome)[],
): ToolDisplay {
  return {
    kind: "registry_candidates",
    title,
    query,
    candidates: candidates.map((c) => ({
      source: c.source,
      registryKey: c.registryKey,
      name: c.name,
      country: c.country,
      city: c.city,
      industry: c.industry,
      legalForm: c.legalForm,
      status: c.status,
      sizeHint: c.sizeHint,
      registryUrl: c.registryUrl,
      sourceRef: c.sourceRef,
      fetchedAt: c.fetchedAt,
      companyId: c.alreadyIngestedCompanyId,
    })),
    sources: sources.map((s) =>
      s.ok
        ? {
            source: s.source,
            ok: true as const,
            count: s.count,
            total: "total" in s ? s.total : undefined,
            warnings: s.warnings,
          }
        : { source: s.source, ok: false as const, reason: s.reason, detail: s.detail },
    ),
  };
}

function candidateEvidence(tool: string, candidates: AnnotatedCandidate[]): EvidenceRef[] {
  return candidates.map((c) => ({
    tool,
    kind: "registry" as const,
    label: `${c.name} (${c.country})`,
    companyId: c.alreadyIngestedCompanyId,
    registryKey: c.registryKey,
    source: c.source,
    ref: c.sourceRef,
    fetchedAt: c.fetchedAt,
  }));
}

const registrySearchArgs = z.object({
  name: z.string().min(2).max(120).describe("Company name to look up in the live public registries"),
  countries: z
    .array(z.string().length(2))
    .optional()
    .describe("Restrict to ISO-3166 alpha-2 countries (NO/FR/DK/DE + GLEIF worldwide); omit to search everywhere"),
  limit: z.number().int().min(1).max(10).optional().describe("Max candidates per registry source (default 6)"),
});
type RegistrySearchArgs = z.infer<typeof registrySearchArgs>;

const registrySearchTool: AgentReadTool<RegistrySearchArgs> = {
  kind: "read",
  name: "registry_search",
  description:
    "LIVE name search across the public business registries (brreg NO, recherche-entreprises FR, cvrapi DK, GLEIF worldwide, Handelsregister DE). " +
    "Use when a company is NOT in the local database (search_companies found nothing). Returns candidate matches with registry key, country, " +
    "address and source reference — pick one and propose ingest_company to bring it into the database. Candidates already ingested carry their companyId. " +
    "Empty results mean no registry match; the German portal is budget-capped and may honestly report 'budget exhausted — try later'.",
  schema: registrySearchArgs,
  async run(ctx, args): Promise<AgentToolResult> {
    const res = await searchRegistriesByName({
      name: args.name,
      countries: args.countries?.map((c) => c.toUpperCase()),
      limit: args.limit ?? 6,
    });
    const candidates = annotateWithLocalDb(ctx, res.candidates);

    const unavailable = res.sources.filter(
      (s): s is Extract<RegistrySourceOutcome, { ok: false }> => !s.ok && s.reason !== "not_searched",
    );
    const searched = res.sources.filter((s) => s.ok).length;
    return {
      data: { query: { name: args.name, countries: args.countries }, candidates, sources: res.sources },
      evidence: candidateEvidence("registry_search", candidates),
      summary:
        `Registry search "${args.name}": ${candidates.length} candidate${candidates.length === 1 ? "" : "s"} ` +
        `from ${searched} source${searched === 1 ? "" : "s"}` +
        (unavailable.length > 0
          ? ` (unavailable: ${unavailable.map((s) => `${s.source} — ${s.reason.replace(/_/g, " ")}`).join(", ")})`
          : ""),
      display: liveCandidatesDisplay(
        "Live registry search",
        `Name search "${args.name}"${args.countries?.length ? ` in ${args.countries.map((c) => c.toUpperCase()).join(", ")}` : ""}`,
        candidates,
        res.sources,
      ),
    };
  },
};

const discoverArgs = z.object({
  countries: z
    .array(z.string().length(2))
    .optional()
    .describe("ISO-3166 alpha-2 countries to discover in (NO/FR faceted; GLEIF needs this). Omit for all faceted sources"),
  nace: z
    .array(z.string().regex(/^\d{2}(\.\d{1,3})?$/))
    .max(6)
    .optional()
    .describe("Industry as NACE/NAF code prefixes, e.g. '43' (construction trades) or '62.01'"),
  region: z
    .string()
    .max(12)
    .optional()
    .describe("Region code: 4-digit Norwegian kommunenummer or French département code (e.g. '69', '2A')"),
  employeesMin: z.number().int().min(0).optional().describe("Minimum head count (size class lower bound)"),
  employeesMax: z.number().int().min(0).optional().describe("Maximum head count (size class upper bound)"),
  keyword: z.string().max(80).optional().describe("Free-text keyword — only used by sources with a fulltext facet (GLEIF)"),
  limit: z.number().int().min(1).max(20).optional().describe("Max candidates per source (default 10, cap 20)"),
});
export type DiscoverArgs = z.infer<typeof discoverArgs>;

/** Human description of the criteria, for summaries and the LIVE header. */
export function describeDiscoveryCriteria(args: DiscoverArgs): string {
  const bits: string[] = [];
  if (args.nace?.length) bits.push(`NACE ${args.nace.join(", ")}`);
  if (args.countries?.length) bits.push(args.countries.map((c) => c.toUpperCase()).join(", "));
  if (args.region) bits.push(`region ${args.region}`);
  if (args.employeesMin !== undefined || args.employeesMax !== undefined) {
    bits.push(`${args.employeesMin ?? 0}–${args.employeesMax ?? "∞"} employees`);
  }
  if (args.keyword) bits.push(`keyword "${args.keyword}"`);
  return bits.length > 0 ? bits.join(" · ") : "no filters";
}

const discoverCompaniesTool: AgentReadTool<DiscoverArgs> = {
  kind: "read",
  name: "discover_companies",
  description:
    "LIVE criteria-based discovery of companies NOT yet in the database, straight from the public registries. " +
    "Filters: industry (NACE/NAF prefix), country, region code, head-count range — applied where the source supports them: " +
    "brreg (NO) and recherche-entreprises (FR) have full facets; GLEIF only country+keyword (skipped when industry/size/region is asked); " +
    "cvrapi (DK) and the German portal have no faceted search and are always reported as skipped-with-reason — for DK/DE use registry_search by name. " +
    "Returns candidates flagged new vs already-ingested (with companyId), capped per source, with honest per-source totals and skip reasons. " +
    "Use when the local screener returns thin results, or when the user wants NEW companies. Propose ingest_companies for chosen new candidates.",
  schema: discoverArgs,
  async run(ctx, args): Promise<AgentToolResult> {
    const res = await discoverCompanies({
      countries: args.countries,
      naceCodes: args.nace,
      region: args.region,
      employeesMin: args.employeesMin,
      employeesMax: args.employeesMax,
      keyword: args.keyword,
      limitPerSource: args.limit ?? 10,
    });
    const candidates = annotateWithLocalDb(ctx, res.candidates);
    const newOnes = candidates.filter((c) => c.alreadyIngestedCompanyId === undefined).length;
    const searched = res.sources.filter((s) => s.ok);
    const skipped = res.sources.filter((s) => !s.ok);
    const totals = searched
      .map((s) => `${s.source} ${s.count}${"total" in s && s.total > s.count ? ` of ${s.total}` : ""}`)
      .join(", ");
    const criteria = describeDiscoveryCriteria(args);
    return {
      data: {
        criteria: args,
        candidates,
        newCandidates: newOnes,
        alreadyIngested: candidates.length - newOnes,
        sources: res.sources,
      },
      evidence: candidateEvidence("discover_companies", candidates),
      summary:
        `Live discovery (${criteria}): ${candidates.length} candidate${candidates.length === 1 ? "" : "s"}` +
        `${candidates.length > 0 ? ` (${newOnes} new)` : ""}` +
        (searched.length > 0 ? ` — ${totals}` : "") +
        (skipped.length > 0 ? `; skipped: ${skipped.map((s) => s.source).join(", ")}` : ""),
      display: liveCandidatesDisplay("Live registry discovery", `Criteria search: ${criteria}`, candidates, res.sources),
    };
  },
};

// -------------------------------------------------------------- ACT tools

function companyName(ctx: AgentToolContext, companyId: number): string | undefined {
  return ctx.db
    .select({ name: schema.companies.name })
    .from(schema.companies)
    .where(eq(schema.companies.id, companyId))
    .get()?.name;
}

const addToPipelineArgs = z.object({
  companyId: z.number().int().positive(),
  thesisId: z.number().int().positive().optional(),
  stage: STAGE_ENUM.optional().describe("Initial stage, default 'identified'"),
});
type AddToPipelineArgs = z.infer<typeof addToPipelineArgs>;

const addToPipelineTool: AgentActTool<AddToPipelineArgs> = {
  kind: "act",
  name: "add_to_pipeline",
  description: "PROPOSE adding a company to the deal pipeline. Requires human confirmation before it executes.",
  schema: addToPipelineArgs,
  propose(ctx, args) {
    const name = companyName(ctx, args.companyId);
    if (!name) return { error: `No company with id ${args.companyId}` };
    const existing = ctx.db
      .select()
      .from(schema.pipelineItems)
      .where(eq(schema.pipelineItems.companyId, args.companyId))
      .get();
    if (existing) return { error: `${name} is already in the pipeline (stage: ${existing.stage})` };
    const stage = args.stage ?? "identified";
    return { summary: `Add ${name} to the pipeline (stage: ${STAGE_LABELS[stage]})` };
  },
  execute(ctx, args) {
    const name = companyName(ctx, args.companyId);
    if (!name) throw new Error(`No company with id ${args.companyId}`);
    const existing = ctx.db
      .select()
      .from(schema.pipelineItems)
      .where(eq(schema.pipelineItems.companyId, args.companyId))
      .get();
    if (existing) return { summary: `${name} was already in the pipeline (stage: ${existing.stage})`, data: { pipelineItemId: existing.id } };
    const row = ctx.db
      .insert(schema.pipelineItems)
      .values({
        companyId: args.companyId,
        thesisId: args.thesisId,
        stage: args.stage ?? "identified",
        createdAt: nowIso(),
        updatedAt: nowIso(),
      })
      .returning()
      .get();
    return { summary: `Added ${name} to the pipeline (stage: ${row.stage})`, data: { pipelineItemId: row.id } };
  },
};

const moveStageArgs = z.object({
  pipelineItemId: z.number().int().positive(),
  targetStage: STAGE_ENUM,
  reason: z.string().max(500).optional().describe("Required when moving to 'passed' or backwards"),
});
type MoveStageArgs = z.infer<typeof moveStageArgs>;

function loadDeal(ctx: AgentToolContext, id: number) {
  return ctx.db
    .select({
      id: schema.pipelineItems.id,
      stage: schema.pipelineItems.stage,
      notes: schema.pipelineItems.notes,
      companyName: schema.companies.name,
    })
    .from(schema.pipelineItems)
    .innerJoin(schema.companies, eq(schema.pipelineItems.companyId, schema.companies.id))
    .where(eq(schema.pipelineItems.id, id))
    .get();
}

const moveStageTool: AgentActTool<MoveStageArgs> = {
  kind: "act",
  name: "move_pipeline_stage",
  description:
    "PROPOSE moving a pipeline deal to another stage. Requires human confirmation; moves to 'passed' or backwards additionally require a stored reason (R-02 matrix).",
  schema: moveStageArgs,
  propose(ctx, args) {
    const deal = loadDeal(ctx, args.pipelineItemId);
    if (!deal) return { error: `No pipeline item with id ${args.pipelineItemId}` };
    if (deal.stage === args.targetStage) return { error: `${deal.companyName} is already in ${STAGE_LABELS[args.targetStage]}` };
    const guard = stageChangeGuard(deal.stage, args.targetStage);
    return {
      summary: `Move ${deal.companyName} from ${STAGE_LABELS[deal.stage as StageId] ?? deal.stage} to ${STAGE_LABELS[args.targetStage]}`,
      requiresReason: guard.kind === "confirm-reason",
      note:
        guard.kind === "confirm-reason"
          ? "This move requires a stored reason (feeds calibration)."
          : undefined,
    };
  },
  execute(ctx, args, opts) {
    const deal = loadDeal(ctx, args.pipelineItemId);
    if (!deal) throw new Error(`No pipeline item with id ${args.pipelineItemId}`);
    const guard = stageChangeGuard(deal.stage, args.targetStage);
    const reason = opts.reason ?? args.reason;
    if (guard.kind === "confirm-reason" && !reason?.trim()) {
      throw new Error(`Moving to ${STAGE_LABELS[args.targetStage]} requires a reason`);
    }
    const notes =
      guard.kind === "confirm-reason" && reason
        ? [deal.notes, stageReasonNote(args.targetStage, reason, nowIso())].filter(Boolean).join("\n")
        : undefined;
    ctx.db
      .update(schema.pipelineItems)
      .set({
        stage: args.targetStage,
        ...(notes !== undefined ? { notes } : {}),
        updatedAt: nowIso(),
      })
      .where(eq(schema.pipelineItems.id, args.pipelineItemId))
      .run();
    return { summary: `Moved ${deal.companyName} to ${STAGE_LABELS[args.targetStage]}` };
  },
};

const setWatchArgs = z.object({
  companyId: z.number().int().positive(),
  watch: z.boolean().describe("true = watch, false = unwatch"),
});
type SetWatchArgs = z.infer<typeof setWatchArgs>;

const setWatchTool: AgentActTool<SetWatchArgs> = {
  kind: "act",
  name: "set_watch",
  description: "PROPOSE watching or unwatching a company (watchtower re-score alerts). Requires human confirmation.",
  schema: setWatchArgs,
  propose(ctx, args) {
    const name = companyName(ctx, args.companyId);
    if (!name) return { error: `No company with id ${args.companyId}` };
    const watched = getWatchlist(ctx.db).includes(args.companyId);
    if (watched === args.watch) return { error: `${name} is ${watched ? "already watched" : "not watched"}` };
    return { summary: `${args.watch ? "Watch" : "Unwatch"} ${name}` };
  },
  execute(ctx, args) {
    const name = companyName(ctx, args.companyId) ?? `company ${args.companyId}`;
    const current = getWatchlist(ctx.db);
    const next = args.watch ? [...current, args.companyId] : current.filter((id) => id !== args.companyId);
    setWatchlist(ctx.db, next);
    return { summary: `${args.watch ? "Watching" : "Unwatched"} ${name}` };
  },
};

const generateDocArgs = z.object({
  companyId: z.number().int().positive(),
  thesisId: z.number().int().positive().optional().describe("Ground the document in this thesis's score"),
});
type GenerateDocArgs = z.infer<typeof generateDocArgs>;

function docGenerationContext(ctx: AgentToolContext, args: GenerateDocArgs) {
  const bundle = getBundle(ctx.db, args.companyId);
  if (!bundle) return undefined;
  const nc = bundleToNormalized(bundle);
  let score: DealScoreResult | undefined;
  let buyBox;
  if (args.thesisId) {
    const thesis = ctx.db.select().from(schema.theses).where(eq(schema.theses.id, args.thesisId)).get();
    if (thesis) buyBox = thesisToBuyBox(thesis);
    const s = ctx.db
      .select()
      .from(schema.scores)
      .where(and(eq(schema.scores.companyId, args.companyId), eq(schema.scores.thesisId, args.thesisId)))
      .get();
    if (s?.resultJson) {
      try {
        score = JSON.parse(s.resultJson) as DealScoreResult;
      } catch {
        score = undefined;
      }
    }
  }
  return { bundle, nc, score, buyBox };
}

function saveDocument(
  ctx: AgentToolContext,
  companyId: number,
  kind: "dossier" | "letter",
  doc: { content: string; provider: string; model: string | null },
) {
  return ctx.db
    .insert(schema.documents)
    .values({
      companyId,
      kind,
      content: doc.content,
      provider: doc.provider,
      model: doc.model,
      createdAt: nowIso(),
    })
    .returning({ id: schema.documents.id })
    .get();
}

const generateDossierTool: AgentActTool<GenerateDocArgs> = {
  kind: "act",
  name: "generate_dossier",
  description: "PROPOSE generating and storing an acquisition dossier for a company (grounded in stored data only). Requires human confirmation.",
  schema: generateDocArgs,
  propose(ctx, args) {
    const name = companyName(ctx, args.companyId);
    if (!name) return { error: `No company with id ${args.companyId}` };
    return { summary: `Generate an acquisition dossier for ${name}` };
  },
  async execute(ctx, args) {
    const gen = docGenerationContext(ctx, args);
    if (!gen) throw new Error(`No company with id ${args.companyId}`);
    const doc = await generateDossier(ctx.db, gen.nc, gen.score, gen.buyBox);
    const saved = saveDocument(ctx, args.companyId, "dossier", doc);
    return {
      summary: `Generated ${doc.live ? "AI" : "deterministic"} dossier for ${gen.bundle.company.name}`,
      data: { documentId: saved.id, live: doc.live },
    };
  },
};

const draftLetterTool: AgentActTool<GenerateDocArgs> = {
  kind: "act",
  name: "draft_owner_letter",
  description:
    "PROPOSE drafting a first-contact owner letter (draft only — nothing is ever sent; per-item human approval per the AI charter). Requires human confirmation.",
  schema: generateDocArgs,
  propose(ctx, args) {
    const name = companyName(ctx, args.companyId);
    if (!name) return { error: `No company with id ${args.companyId}` };
    return {
      summary: `Draft an owner letter for ${name}`,
      note: "Draft only — sending always needs separate per-item human approval.",
    };
  },
  async execute(ctx, args) {
    const gen = docGenerationContext(ctx, args);
    if (!gen) throw new Error(`No company with id ${args.companyId}`);
    const doc = await generateLetter(ctx.db, gen.nc, gen.score);
    const saved = saveDocument(ctx, args.companyId, "letter", doc);
    return {
      summary: `Drafted ${doc.live ? "AI" : "deterministic"} owner letter for ${gen.bundle.company.name}`,
      data: { documentId: saved.id, live: doc.live },
    };
  },
};

const runScanArgs = z.object({
  thesisId: z.number().int().positive().describe("Thesis whose buy-box drives the registry scan"),
});
type RunScanArgs = z.infer<typeof runScanArgs>;

const runScanTool: AgentActTool<RunScanArgs> = {
  kind: "act",
  name: "run_scan",
  description:
    "PROPOSE running a registry scan for a thesis (fetches from public registries within polite rate limits; can take minutes). Requires human confirmation.",
  schema: runScanArgs,
  propose(ctx, args) {
    const thesis = ctx.db.select().from(schema.theses).where(eq(schema.theses.id, args.thesisId)).get();
    if (!thesis) return { error: `No thesis with id ${args.thesisId}` };
    return {
      summary: `Run a registry scan for thesis "${thesis.name}"`,
      note: "Live registry fetches within polite per-host rate limits; may take several minutes.",
    };
  },
  async execute(ctx, args) {
    const result = await runScan(ctx.db, args.thesisId);
    const totals = Object.values(result.stats).reduce(
      (acc, s) => ({ found: acc.found + s.found, created: acc.created + s.created, updated: acc.updated + s.updated }),
      { found: 0, created: 0, updated: 0 },
    );
    return {
      summary: `Scan finished: ${totals.found} found, ${totals.created} new, ${totals.updated} updated, ${result.scored} scored`,
      data: { syncRunId: result.syncRunId, stats: result.stats, newMatches: result.newMatches },
    };
  },
};

const ingestCompanyArgs = z.object({
  source: z.enum(REGISTRY_SEARCH_SOURCES).describe("Registry source of the chosen candidate (from registry_search)"),
  registryKey: z
    .string()
    .min(4)
    .max(60)
    .describe("Registry key of the chosen candidate, e.g. NO:916437070 or DE:R3306:HRB45250"),
  name: z.string().min(1).max(200).describe("Candidate company name (shown on the confirmation card)"),
  country: z.string().length(2).describe("ISO-3166 alpha-2 country of the candidate"),
});
type IngestCompanyArgs = z.infer<typeof ingestCompanyArgs>;

function existingByRegistryKey(ctx: AgentToolContext, registryKey: string) {
  return ctx.db
    .select({ id: schema.companies.id, name: schema.companies.name, registryKey: schema.companies.registryKey })
    .from(schema.companies)
    .where(eq(schema.companies.registryKey, registryKey))
    .get();
}

const ingestCompanyTool: AgentActTool<IngestCompanyArgs> = {
  kind: "act",
  name: "ingest_company",
  description:
    "PROPOSE ingesting one registry_search candidate into the company database. Requires human confirmation. " +
    "On confirm: fetches the full record live from its registry, persists it with per-field provenance, enriches it in the same pass " +
    "(GLEIF LEI/ownership, registry depth, website scan where available) and computes the initial " +
    "score against every active thesis. Returns the new company id plus an honest DataConfidence/status summary.",
  schema: ingestCompanyArgs,
  propose(ctx, args) {
    const existing = existingByRegistryKey(ctx, args.registryKey);
    if (existing) {
      return {
        error: `${existing.name} [${existing.registryKey}] is already ingested as company ${existing.id} — use get_company_profile instead`,
      };
    }
    return {
      summary: `Ingest ${args.name} [${args.registryKey}] from ${args.source} into the company database`,
      note: "Live registry fetch on confirmation; the record is persisted with per-field provenance, enriched from linked sources (GLEIF ownership, registry depth, website) and scored.",
    };
  },
  async execute(ctx, args) {
    const existing = existingByRegistryKey(ctx, args.registryKey);
    if (existing) {
      return {
        summary: `${existing.name} [${existing.registryKey}] was already ingested as company ${existing.id}`,
        data: { companyId: existing.id, created: false },
      };
    }
    const fetched = await fetchRegistryCompany(args.source, args.registryKey);
    if (!fetched.ok) {
      // Typed refusal (incl. the German portal's "budget exhausted — try
      // later") — surfaces as a failed proposal, never a fabricated company.
      throw new Error(`Cannot ingest ${args.name} [${args.registryKey}]: ${fetched.detail}`);
    }
    const persisted = persistCompany(ctx.db, fetched.company);
    // Enrich in the same pass so cross-source data (GLEIF LEI/ownership, NO
    // accounts, FR ratios, website signals) is on the profile immediately —
    // not "after the next scan". Best-effort: the record is already persisted.
    let enrichedSources: string[] = [];
    try {
      enrichedSources = (await enrichCompany(ctx.db, persisted.companyId)).enriched;
    } catch {
      // depth arrives with the next scan or queue drain instead
    }
    const scores = rescoreCompany(ctx.db, persisted.companyId);

    const scoreBits =
      scores.length === 0
        ? "no active thesis — stored unscored (create or activate a buy-box to score it)"
        : scores
            .map(
              (s) =>
                `${s.status}${s.dealScore !== undefined ? ` ${s.dealScore}` : ""} (DC ${s.dc.toFixed(2)}) under "${s.thesisName}"`,
            )
            .join("; ");
    const enrichedBit =
      enrichedSources.length > 0
        ? ` Enriched live from ${enrichedSources.join(", ")}.`
        : " No additional cross-source data found right now.";
    const queued = scores.some((s) => s.status === "enrich")
      ? " Remaining officers/financials depth arrives with the next scan or queue drain."
      : "";
    return {
      summary:
        `Ingested ${fetched.company.name.value} [${fetched.company.registryKey}] as company ${persisted.companyId}` +
        `${persisted.mergedInto ? ` (merged into existing record ${persisted.mergedInto})` : ""} — ${scoreBits}.${enrichedBit}${queued}`,
      data: {
        companyId: persisted.companyId,
        created: persisted.created,
        mergedInto: persisted.mergedInto,
        enrichedSources,
        scores,
      },
    };
  },
};

const ingestBatchArgs = z.object({
  candidates: z
    .array(
      z.object({
        source: z.enum(REGISTRY_SEARCH_SOURCES).describe("Registry source of the candidate"),
        registryKey: z.string().min(4).max(60).describe("Registry key, e.g. NO:916437070"),
        name: z.string().min(1).max(200).describe("Candidate name (shown on the confirmation card)"),
        country: z.string().length(2).describe("ISO-3166 alpha-2 country"),
      }),
    )
    .min(1)
    .max(10)
    .describe("Candidates from discover_companies or registry_search to ingest in one confirmed batch"),
});
type IngestBatchArgs = z.infer<typeof ingestBatchArgs>;

/** Batch args deduped by registryKey (models may repeat candidates). */
function dedupeBatch(args: IngestBatchArgs): IngestBatchArgs["candidates"] {
  const seen = new Set<string>();
  return args.candidates.filter((c) => {
    if (seen.has(c.registryKey)) return false;
    seen.add(c.registryKey);
    return true;
  });
}

const ingestCompaniesTool: AgentActTool<IngestBatchArgs> = {
  kind: "act",
  name: "ingest_companies",
  description:
    "PROPOSE ingesting SEVERAL live-search candidates (from discover_companies or registry_search) in one batch. " +
    "One human confirmation covers the whole batch; on confirm each record is fetched live from its registry, " +
    "persisted with per-field provenance, enriched in the same pass (GLEIF LEI/ownership, registry depth) and scored against every active thesis. " +
    "Already-ingested candidates are skipped honestly; per-candidate fetch failures never invent data. " +
    "For a single company prefer ingest_company.",
  schema: ingestBatchArgs,
  propose(ctx, args) {
    const unique = dedupeBatch(args);
    const fresh = unique.filter((c) => !existingByRegistryKey(ctx, c.registryKey));
    if (fresh.length === 0) {
      return {
        error:
          unique.length === 1
            ? `${unique[0].name} [${unique[0].registryKey}] is already ingested — use get_company_profile instead`
            : `All ${unique.length} candidates are already ingested — nothing to do`,
      };
    }
    const shown = fresh.slice(0, 3).map((c) => `${c.name} [${c.registryKey}]`);
    const more = fresh.length - shown.length;
    const skipped = unique.length - fresh.length;
    return {
      summary:
        `Ingest ${fresh.length} compan${fresh.length === 1 ? "y" : "ies"} from the live registries: ` +
        shown.join(", ") +
        (more > 0 ? ` +${more} more` : ""),
      note:
        `Live registry fetches on confirmation; each record is persisted with per-field provenance, enriched from linked sources and scored.` +
        (skipped > 0 ? ` ${skipped} already-ingested candidate${skipped === 1 ? "" : "s"} will be skipped.` : ""),
    };
  },
  async execute(ctx, args) {
    const unique = dedupeBatch(args);
    const outcomes: {
      registryKey: string;
      name: string;
      ok: boolean;
      companyId?: number;
      created?: boolean;
      error?: string;
    }[] = [];
    // Sequential on purpose: politeFetch throttles per host, and one failing
    // candidate must not abort the rest of the batch.
    for (const c of unique) {
      const existing = existingByRegistryKey(ctx, c.registryKey);
      if (existing) {
        outcomes.push({ registryKey: c.registryKey, name: existing.name, ok: true, companyId: existing.id, created: false });
        continue;
      }
      try {
        const fetched = await fetchRegistryCompany(c.source, c.registryKey);
        if (!fetched.ok) {
          outcomes.push({ registryKey: c.registryKey, name: c.name, ok: false, error: fetched.detail });
          continue;
        }
        const persisted = persistCompany(ctx.db, fetched.company);
        // Same-pass enrichment as ingest_company: cross-source data (GLEIF
        // LEI/ownership, registry depth) lands now, not with the next scan.
        try {
          await enrichCompany(ctx.db, persisted.companyId);
        } catch {
          // best-effort — the record is persisted; depth arrives via the queue
        }
        rescoreCompany(ctx.db, persisted.companyId);
        outcomes.push({
          registryKey: c.registryKey,
          name: fetched.company.name.value,
          ok: true,
          companyId: persisted.companyId,
          created: persisted.created,
        });
      } catch (err) {
        outcomes.push({
          registryKey: c.registryKey,
          name: c.name,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    const created = outcomes.filter((o) => o.ok && o.created);
    const already = outcomes.filter((o) => o.ok && o.created === false);
    const failed = outcomes.filter((o) => !o.ok);
    if (created.length === 0 && failed.length > 0) {
      // Nothing new came in — surface as a failed proposal, never silence.
      throw new Error(
        `Batch ingest failed: ${failed.map((o) => `${o.name} — ${o.error}`).join("; ")}` +
          (already.length > 0 ? ` (${already.length} already ingested)` : ""),
      );
    }
    return {
      summary:
        `Ingested ${created.length} of ${unique.length} compan${unique.length === 1 ? "y" : "ies"}` +
        (already.length > 0 ? `, ${already.length} already present` : "") +
        (failed.length > 0 ? `, ${failed.length} failed (${failed.map((o) => `${o.name} — ${o.error}`).join("; ")})` : "") +
        ". Each new record is enriched from linked sources and scored.",
      data: { outcomes },
    };
  },
};

// ---------------------------------------------------------------- registry

export const AGENT_TOOLS: readonly AgentTool[] = [
  screenCompaniesTool,
  searchCompaniesTool,
  companyProfileTool,
  listAlertsTool,
  listThesesTool,
  listPipelineTool,
  registrySearchTool,
  discoverCompaniesTool,
  addToPipelineTool,
  moveStageTool,
  setWatchTool,
  generateDossierTool,
  draftLetterTool,
  runScanTool,
  ingestCompanyTool,
  ingestCompaniesTool,
];

export function getAgentTool(name: string): AgentTool | undefined {
  return AGENT_TOOLS.find((t) => t.name === name);
}

/** Provider-facing tool specs (JSON Schema via zod). */
export function agentToolSpecs(): AiToolSpec[] {
  return AGENT_TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: z.toJSONSchema(t.schema, { io: "input" }) as Record<string, unknown>,
  }));
}

/** Parse raw model-supplied arguments against the tool's schema. */
export function parseAgentToolArgs(
  tool: AgentTool,
  raw: Record<string, unknown>,
): { ok: true; args: unknown } | { ok: false; error: string } {
  const res = tool.schema.safeParse(raw);
  if (res.success) return { ok: true, args: res.data };
  const issues = res.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
  return { ok: false, error: `Invalid arguments for ${tool.name}: ${issues}` };
}
