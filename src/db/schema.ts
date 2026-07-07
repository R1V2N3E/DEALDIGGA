import { index, integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

/**
 * All JSON columns store serialized objects documented next to the column.
 * Timestamps are ISO-8601 strings (UTC).
 */

export const companies = sqliteTable(
  "companies",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** Globally unique source key, e.g. "NO:911577240", "LEI:98450...". */
    registryKey: text("registry_key").notNull().unique(),
    country: text("country").notNull(),
    name: text("name").notNull(),
    registryId: text("registry_id"),
    lei: text("lei"),
    legalForm: text("legal_form"),
    status: text("status"), // active | inactive | unknown
    addressLine: text("address_line"),
    postalCode: text("postal_code"),
    city: text("city"),
    region: text("region"),
    industryCode: text("industry_code"),
    industrySystem: text("industry_system"),
    industryLabel: text("industry_label"),
    incorporated: text("incorporated"),
    employeesCount: integer("employees_count"),
    employeesMin: integer("employees_min"),
    employeesMax: integer("employees_max"),
    employeesYear: integer("employees_year"),
    website: text("website"),
    email: text("email"),
    phone: text("phone"),
    description: text("description"),
    inGroup: integer("in_group", { mode: "boolean" }),
    ownedByNaturalPersons: integer("owned_by_natural_persons", { mode: "boolean" }),
    parentName: text("parent_name"),
    webOk: integer("web_ok", { mode: "boolean" }),
    webHttpStatus: integer("web_http_status"),
    webTitle: text("web_title"),
    webCopyrightYear: integer("web_copyright_year"),
    webLastModified: text("web_last_modified"),
    webFetchedAt: text("web_fetched_at"),
    /** Last full website enrichment scan (webscan), ISO. Internal class. */
    webScannedAt: text("web_scanned_at"),
    /** Last patent-register lookup (EPO LOD), ISO — set even when 0 matches. */
    patentsScannedAt: text("patents_scanned_at"),
    /** Last website-discovery lookup (e.g. ADEME RGE for FR), ISO — set even when nothing found. */
    websiteLookupAt: text("website_lookup_at"),
    registryUrl: text("registry_url"),
    /** JSON: Record<fieldName, {source, ref, fetchedAt}> per-field provenance. */
    provJson: text("prov_json").notNull().default("{}"),
    firstSeenAt: text("first_seen_at").notNull(),
    lastSyncedAt: text("last_synced_at").notNull(),
  },
  (t) => [
    index("companies_country_idx").on(t.country),
    index("companies_industry_idx").on(t.industryCode),
  ],
);

export const officers = sqliteTable(
  "officers",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    companyId: integer("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    role: text("role").notNull(),
    roleCode: text("role_code"),
    /** Confidential (officer PII). Birth YEAR only — GDPR minimization, security charter §7.3.2/F7. */
    birthYear: integer("birth_year"),
    active: integer("active", { mode: "boolean" }).notNull().default(true),
    source: text("source").notNull(),
    ref: text("ref").notNull(),
    fetchedAt: text("fetched_at").notNull(),
  },
  (t) => [index("officers_company_idx").on(t.companyId)],
);

export const financials = sqliteTable(
  "financials",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    companyId: integer("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    year: integer("year").notNull(),
    currency: text("currency").notNull(),
    revenue: real("revenue"),
    ebitda: real("ebitda"),
    ebit: real("ebit"),
    netIncome: real("net_income"),
    equity: real("equity"),
    totalAssets: real("total_assets"),
    debt: real("debt"),
    /**
     * Filed-ratio depth (public class, P1-05): sourced from official filing
     * ratio datasets (e.g. FR ratios_inpi_bce). All nullable — present only
     * when the filing publishes them.
     */
    equityRatioPct: real("equity_ratio_pct"), // autonomie financière, equity / balance-sheet total × 100
    bfrPctRevenue: real("bfr_pct_revenue"), // working capital (BFR) / revenue × 100
    receivableDays: real("receivable_days"), // DSO
    inventoryDays: real("inventory_days"), // DIO
    payableDays: real("payable_days"), // DPO
    cafPctRevenue: real("caf_pct_revenue"), // cash flow (CAF) / revenue × 100
    source: text("source").notNull(),
    ref: text("ref").notNull(),
    fetchedAt: text("fetched_at").notNull(),
  },
  (t) => [
    uniqueIndex("financials_company_year_source_idx").on(t.companyId, t.year, t.source),
    index("financials_company_idx").on(t.companyId),
  ],
);

/**
 * Website-enrichment facts (P1-05). Internal class — derived signals from a
 * company's own public website, one row per (company, signal key). Grounding
 * per docs/ai-quality-charter.md: every row stores the deterministic
 * extraction evidence — source URL(s) + text snippet(s) + retrieval date.
 */
export const webSignals = sqliteTable(
  "web_signals",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    companyId: integer("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    /** Signal key, e.g. "certifications", "revenue_model", "export_orientation". */
    key: text("key").notNull(),
    /** Signal value: a ladder class or compact JSON (shape per key, documented in webscan-extract.ts). */
    value: text("value").notNull(),
    /** JSON {url, snippet}[] — extraction evidence (grounding contract). */
    evidenceJson: text("evidence_json").notNull(),
    fetchedAt: text("fetched_at").notNull(),
  },
  (t) => [
    uniqueIndex("web_signals_company_key_idx").on(t.companyId, t.key),
    index("web_signals_company_idx").on(t.companyId),
  ],
);

/**
 * Patent families matched to a company (P1-06). Public class — from the EPO
 * Linked Open Data SPARQL endpoint (data.epo.org, CC-BY-compatible reuse).
 * One row per (company, EP application). Rows exist ONLY for conservative
 * exact matches (normalized applicant name + country); the applicant string
 * as registered is stored as match evidence.
 */
export const patents = sqliteTable(
  "patents",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    companyId: integer("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    /** EP application number, e.g. "13789337" (unique within EP). */
    applicationNumber: text("application_number").notNull(),
    /** Representative publication, e.g. "EP2914916 A1". */
    publicationNumber: text("publication_number"),
    filingDate: text("filing_date"),
    /** Latest publication kind seen: B* kinds mean granted. */
    granted: integer("granted", { mode: "boolean" }).notNull().default(false),
    title: text("title"),
    /** Primary CPC/IPC class, e.g. "F24H", when exposed. */
    ipcClass: text("ipc_class"),
    /** Applicant name exactly as registered at the EPO (match evidence). */
    applicantName: text("applicant_name").notNull(),
    applicantCountry: text("applicant_country"),
    /** Entity-matching rule that attributed this row, e.g. "exact-normalized-name+country". */
    matchMethod: text("match_method").notNull(),
    source: text("source").notNull(),
    ref: text("ref").notNull(),
    fetchedAt: text("fetched_at").notNull(),
  },
  (t) => [
    uniqueIndex("patents_company_application_idx").on(t.companyId, t.applicationNumber),
    index("patents_company_idx").on(t.companyId),
  ],
);

export const theses = sqliteTable("theses", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  description: text("description"),
  /** JSON string[] of ISO country codes. */
  countriesJson: text("countries_json").notNull().default("[]"),
  /** JSON string[] of NACE code prefixes. */
  naceCodesJson: text("nace_codes_json").notNull().default("[]"),
  /** JSON string[] of free-text search keywords. */
  keywordsJson: text("keywords_json").notNull().default("[]"),
  employeesMin: integer("employees_min"),
  employeesMax: integer("employees_max"),
  profitMinEur: real("profit_min_eur"),
  profitMaxEur: real("profit_max_eur"),
  revenueMinEur: real("revenue_min_eur"),
  revenueMaxEur: real("revenue_max_eur"),
  minCompanyAgeYears: integer("min_company_age_years"),
  ownerAgeMin: integer("owner_age_min"),
  maxMultiple: real("max_multiple"),
  /** JSON ScoreWeights. */
  weightsJson: text("weights_json").notNull(),
  active: integer("active", { mode: "boolean" }).notNull().default(true),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

/**
 * Saved screener views (ux charter §3 S7, roadmap R-03b). Internal class —
 * named bookmarks over the screener's canonical URL state (S6).
 * `state` stores the serialized searchParams string produced by
 * src/lib/screener-params.ts with meta params (thesis/view) stripped —
 * the thesis scope lives on thesis_id. Params unknown to the current
 * version are preserved verbatim (S6 forward-compat).
 */
export const savedViews = sqliteTable(
  "saved_views",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** NULL = the thesis-less "Best score (any buy-box)" screener context. */
    thesisId: integer("thesis_id").references(() => theses.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** Serialized screener URL state (query-string form, not JSON). */
    state: text("state").notNull(),
    /** At most one default per thesis scope — enforced in src/db/saved-views.ts. */
    isDefault: integer("is_default", { mode: "boolean" }).notNull().default(false),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [index("saved_views_thesis_idx").on(t.thesisId)],
);

export const scores = sqliteTable(
  "scores",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    companyId: integer("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    thesisId: integer("thesis_id")
      .notNull()
      .references(() => theses.id, { onDelete: "cascade" }),
    /**
     * Legacy fit/sellability/confidence model columns — nullable since the
     * AQ/CP/SO migration; only rows not yet re-scored still carry values.
     */
    fit: real("fit"),
    sellability: real("sellability"),
    confidence: real("confidence"),
    composite: real("composite"),
    /** Legacy JSON ScoreSignal[] (old model); null on new-model rows. */
    signalsJson: text("signals_json"),
    // ---- canonical model (docs/evaluation-framework.md §7) ----
    /** Dimension scores 0–100. */
    aq: real("aq"),
    cp: real("cp"),
    so: real("so"),
    /** DataConfidence 0–1, two decimals. */
    dc: real("dc"),
    /** Composite: dealScoreRaw × (0.5 + 0.5·DC), rounded. */
    dealScore: real("deal_score"),
    dealScoreRaw: real("deal_score_raw"),
    /** Tier A/B/C/D (§7.3); null when not ranked. */
    tier: text("tier"),
    /** ranked | screened_out | disqualified | stand_out_fail | enrich. */
    status: text("status"),
    statusReason: text("status_reason"),
    /** JSON ScoreFlag[] — gates, caps, warnings (§2.4). */
    flagsJson: text("flags_json"),
    /** JSON DealScoreResult — full §7.5 evidence tree for the UI. */
    resultJson: text("result_json"),
    frameworkVersion: text("framework_version"),
    /** Thesis snapshot version (updatedAt) the score was computed under. */
    thesisVersion: text("thesis_version"),
    computedAt: text("computed_at").notNull(),
  },
  (t) => [
    uniqueIndex("scores_company_thesis_idx").on(t.companyId, t.thesisId),
    index("scores_thesis_idx").on(t.thesisId),
    index("scores_composite_idx").on(t.composite),
    index("scores_deal_score_idx").on(t.dealScore),
  ],
);

export const PIPELINE_STAGES = [
  "identified",
  "researched",
  "contacted",
  "in_dialogue",
  "loi",
  "diligence",
  "closed",
  "passed",
] as const;
export type PipelineStage = (typeof PIPELINE_STAGES)[number];

export const pipelineItems = sqliteTable(
  "pipeline_items",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    companyId: integer("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    thesisId: integer("thesis_id").references(() => theses.id, { onDelete: "set null" }),
    stage: text("stage").notNull().default("identified"),
    notes: text("notes"),
    position: integer("position").notNull().default(0),
    /** JSON DealInputs override for this deal, if customized. */
    valuationJson: text("valuation_json"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [uniqueIndex("pipeline_company_idx").on(t.companyId)],
);

export const alerts = sqliteTable(
  "alerts",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    type: text("type").notNull(), // new_match | score_change | new_financials | sync
    title: text("title").notNull(),
    body: text("body"),
    companyId: integer("company_id").references(() => companies.id, { onDelete: "cascade" }),
    thesisId: integer("thesis_id").references(() => theses.id, { onDelete: "cascade" }),
    read: integer("read", { mode: "boolean" }).notNull().default(false),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("alerts_created_idx").on(t.createdAt)],
);

export const documents = sqliteTable(
  "documents",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    companyId: integer("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(), // dossier | letter
    content: text("content").notNull(),
    provider: text("provider").notNull(),
    model: text("model"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("documents_company_idx").on(t.companyId)],
);

export const syncRuns = sqliteTable("sync_runs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  thesisId: integer("thesis_id").references(() => theses.id, { onDelete: "set null" }),
  status: text("status").notNull(), // running | done | error
  startedAt: text("started_at").notNull(),
  finishedAt: text("finished_at"),
  /** JSON per-connector stats: {connector: {found, imported, enriched, errors[]}} */
  statsJson: text("stats_json"),
  error: text("error"),
});

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

/**
 * AI agent runs (R-08). One row per agent invocation so the UI can render
 * history. Confidential class (join rule §1.1): the transcript/answer may
 * reference pipeline and thesis associations — treat like `documents`
 * content for the §3.3 encryption and §7.4 export-exclusion lists.
 * transcript_json holds displayed content + references only (AI charter
 * §3.2); raw prompts are never stored — input_hash is their SHA-256.
 */
export const agentRuns = sqliteTable(
  "agent_runs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    startedAt: text("started_at").notNull(),
    finishedAt: text("finished_at"),
    status: text("status").notNull(), // running | done | error
    /** The operator's request, verbatim. */
    question: text("question").notNull(),
    provider: text("provider").notNull(),
    model: text("model"),
    live: integer("live", { mode: "boolean" }).notNull().default(false),
    /** SHA-256 of the full prompt-input snapshot (charter §3.2); null on fallback runs. */
    inputHash: text("input_hash"),
    /** JSON AgentTranscriptEntry[] — user/assistant text, tool calls with evidence refs. */
    transcriptJson: text("transcript_json").notNull().default("[]"),
    /** JSON ProposedAction[] — gated ACT proposals with confirmation status. */
    proposalsJson: text("proposals_json").notNull().default("[]"),
    error: text("error"),
  },
  (t) => [index("agent_runs_started_idx").on(t.startedAt)],
);

/**
 * Append-only audit trail (security charter §7.1). Internal class.
 * App code inserts only — never updates or deletes rows. `detail` holds
 * references (key names, counts, filters), never confidential payloads.
 */
export const auditLog = sqliteTable(
  "audit_log",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    ts: text("ts").notNull(),
    /** v1 single-user: always "local-operator"; team mode: user id. */
    actor: text("actor").notNull().default("local-operator"),
    /** e.g. settings_change | export | outreach_approval | erasure */
    action: text("action").notNull(),
    /** Object reference: settings key list, export id, company id... */
    subject: text("subject"),
    /** JSON detail: references only, no confidential values. */
    detailJson: text("detail_json"),
  },
  (t) => [index("audit_log_ts_idx").on(t.ts)],
);
