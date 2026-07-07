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
    birthDate: text("birth_date"),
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
    source: text("source").notNull(),
    ref: text("ref").notNull(),
    fetchedAt: text("fetched_at").notNull(),
  },
  (t) => [
    uniqueIndex("financials_company_year_source_idx").on(t.companyId, t.year, t.source),
    index("financials_company_idx").on(t.companyId),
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
    fit: real("fit").notNull(),
    sellability: real("sellability").notNull(),
    confidence: real("confidence").notNull(),
    composite: real("composite").notNull(),
    /** JSON ScoreSignal[]. */
    signalsJson: text("signals_json").notNull(),
    computedAt: text("computed_at").notNull(),
  },
  (t) => [
    uniqueIndex("scores_company_thesis_idx").on(t.companyId, t.thesisId),
    index("scores_thesis_idx").on(t.thesisId),
    index("scores_composite_idx").on(t.composite),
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
