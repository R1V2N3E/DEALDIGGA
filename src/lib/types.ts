/**
 * Cross-domain contract types.
 * Shared by connectors (produce NormalizedCompany), scoring (consume it),
 * the AI layer and the UI. Keep changes additive.
 */

export type SourceId =
  | "brreg"
  | "recherche-entreprises"
  | "gleif"
  | "cvrapi"
  | "de-handelsregister" // German commercial register via the common register portal, P3-02b
  | "openregister" // OpenRegister API — German financials aggregator (Bundesanzeiger-derived), P3-02c
  | "websignal"
  | "epo-lod" // EPO Linked Open Data (patent families), P1-06
  | "ademe-rge" // ADEME RGE certified-company directory (FR website discovery), P1-06
  | "derived"; // derived in-repo from already-ingested registry records (no fetch)

/** How a datum was extracted from its source (evaluation framework §6.1). */
export type ExtractionMethod =
  | "structured_parse"
  | "deterministic"
  | "llm_extraction"
  | "llm_classification"
  | "model_inference";

/** Where a piece of data came from. Mandatory on every ingested field. */
export interface Provenance {
  source: SourceId;
  /** Human-followable reference: API URL or record locator. */
  ref: string;
  fetchedAt: string; // ISO timestamp
  /** Extraction method; connectors default to structured_parse when omitted. */
  method?: ExtractionMethod;
}

export interface FieldValue<T> {
  value: T;
  prov: Provenance;
}

export interface Officer {
  name: string;
  role: string;
  roleCode?: string;
  /**
   * Birth YEAR only (e.g. 1968). Connectors must truncate fuller source
   * granularity at normalization — GDPR minimization (security charter §7.3.2).
   */
  birthYear?: number;
  active: boolean;
}

export interface FinancialYear {
  year: number;
  currency: string;
  revenue?: number;
  ebitda?: number;
  ebit?: number;
  netIncome?: number;
  equity?: number;
  totalAssets?: number;
  debt?: number;
  /** Filed-ratio depth (P1-05), present only when the filing publishes them. */
  equityRatioPct?: number; // equity / balance-sheet total × 100 (autonomie financière)
  bfrPctRevenue?: number; // working capital (BFR) / revenue × 100
  receivableDays?: number; // DSO
  inventoryDays?: number; // DIO
  payableDays?: number; // DPO
  cafPctRevenue?: number; // cash flow (CAF) / revenue × 100
}

export interface WebSignal {
  url: string;
  ok: boolean;
  httpStatus?: number;
  title?: string;
  /** Latest copyright year found in the homepage HTML. */
  copyrightYear?: number;
  lastModified?: string;
  fetchedAt: string;
}

/**
 * Website-enrichment fact keys (P1-05). Deterministic extraction from the
 * company's own public site; the exact value shape per key is documented in
 * src/connectors/webscan-extract.ts.
 */
export type WebFactKey =
  | "crawl" // meta: pages fetched, robots respected
  | "revenue_model" // aftermarket | mixed | project_services
  | "product_offering" // branded_products | products_and_services | services_only
  | "qualification_barriers" // qualified_into_customers | none_found
  | "installed_base" // claimed_base | aftermarket_presence | none_found
  | "contract_visibility" // multi_year_evidence | partnerships_claimed | none_found
  | "certifications" // JSON {names: string[], highBarrier: string[]} of certification claims (uncorroborated)
  | "rnd_signals" // JSON string[] of R&D signal categories found
  | "authority_signals" // JSON string[] of external-recognition signals found
  | "leadership_claims" // JSON string[] of self-published leadership claims (uncorroborated)
  | "hiring" // apprenticeship_and_hiring | hiring_active | none_found
  | "engineering_roles" // JSON {engineering: number, total: number} role keyword counts
  | "digital_channel" // shop_or_configurator | none_found
  | "export_orientation" // JSON {languages: number, exportSignals: string[]}
  | "founding_year_claim" // "1948" — self-published founding year
  | "officers_corroborated"; // JSON string[] of registry officer names found on the site

/** One deterministic web-extraction fact with its grounding evidence. */
export interface WebFact {
  key: WebFactKey;
  value: string;
  /** Every fact stores where it was seen: URL + extracted text snippet. */
  evidence: { url: string; snippet: string }[];
  fetchedAt: string;
}

/**
 * One EP patent application conservatively matched to the company (P1-06).
 * Source: EPO Linked Open Data. `applicantName` is the string as registered —
 * kept as evidence of the exact-match attribution.
 */
export interface PatentFamily {
  applicationNumber: string;
  publicationNumber?: string;
  filingDate?: string; // ISO date
  granted: boolean;
  title?: string;
  ipcClass?: string;
  applicantName: string;
  applicantCountry?: string;
  /** Entity-matching rule, e.g. "exact-normalized-name+country". */
  matchMethod: string;
}

/**
 * Derived registry-cohort statistics for the company's NACE division ×
 * country (P1-06). Computed in-repo from already-ingested rows — an observed
 * LOWER BOUND on the true cohort, never a market-size claim. Used by
 * aq.mkt.fragmentation; the full basis is stored as factor evidence.
 */
export interface CohortStats {
  /** Cohort definition, e.g. "NACE 43 × NO". */
  cohortKey: string;
  naceDivision: string;
  country: string;
  /** Companies observed in our ingested data for this cohort. */
  observedCount: number;
  /** Of those, how many have ≤ maxEmployees of the subject (size-peer share basis). */
  smallPeerCount: number;
  /** Median employee count across cohort members with headcount data. */
  medianEmployees?: number;
  /** ISO date the cohort was computed from the DB. */
  computedAt: string;
}

export interface OwnershipSignal {
  /** Company reports belonging to a corporate group. */
  inGroup?: boolean;
  /** Registry states the entity is owned/controlled by natural persons. */
  ownedByNaturalPersons?: boolean;
  parentName?: string;
}

export interface AddressValue {
  line?: string;
  postalCode?: string;
  city?: string;
  region?: string;
}

export interface IndustryValue {
  code?: string;
  system?: "NACE" | "NAF" | "DK" | "ELF" | "OTHER";
  label?: string;
}

export interface EmployeesValue {
  count?: number;
  min?: number;
  max?: number;
  year?: number;
}

/**
 * Registry-agnostic company shape produced by every connector.
 * `registryKey` is globally unique, e.g. "NO:911577240", "FR:820789295",
 * "LEI:9845006561C6489A3C29", "DK:61056416".
 */
export interface NormalizedCompany {
  registryKey: string;
  country: string; // ISO-3166-1 alpha-2
  name: FieldValue<string>;
  registryId?: FieldValue<string>;
  lei?: FieldValue<string>;
  legalForm?: FieldValue<string>;
  status?: FieldValue<"active" | "inactive" | "unknown">;
  address?: FieldValue<AddressValue>;
  industry?: FieldValue<IndustryValue>;
  incorporated?: FieldValue<string>; // ISO date
  employees?: FieldValue<EmployeesValue>;
  website?: FieldValue<string>;
  email?: FieldValue<string>;
  phone?: FieldValue<string>;
  description?: FieldValue<string>;
  ownership?: FieldValue<OwnershipSignal>;
  officers?: { list: Officer[]; prov: Provenance };
  financials?: { years: FinancialYear[]; prov: Provenance };
  webSignal?: WebSignal;
  /** Website-enrichment facts (P1-05); each fact carries its own evidence. */
  webFacts?: WebFact[];
  /**
   * EP patent applications matched to this company (P1-06). Present after a
   * patent scan: an empty list is an OBSERVED ABSENCE (we looked, found none)
   * — distinct from `undefined` (never scanned).
   */
  patents?: { list: PatentFamily[]; prov: Provenance };
  /** Derived registry-cohort stats for aq.mkt.fragmentation (P1-06). */
  cohort?: FieldValue<CohortStats>;
  /** Deep link into the source registry UI. */
  registryUrl?: string;
}

/** A buy-box / acquisition thesis: everything the scorer needs. */
export interface BuyBox {
  countries: string[];
  /** NACE code prefixes, e.g. ["43.22", "25.6"]. */
  naceCodes: string[];
  keywords: string[];
  /** NACE prefixes excluded by the thesis (framework gate G5). */
  naceCodesExclude?: string[];
  employeesMin?: number;
  employeesMax?: number;
  /** Yearly profit (net income) band, EUR. */
  profitMinEur?: number;
  profitMaxEur?: number;
  revenueMinEur?: number;
  revenueMaxEur?: number;
  minCompanyAgeYears?: number;
  /** Owner/officer age from which succession pressure is assumed. */
  ownerAgeMin?: number;
  /** Max valuation multiple you are willing to pay on profit. */
  maxMultiple?: number;
  /** Dimension weights for the DealScore roll-up (framework §7.1). */
  weights: DimensionWeights;
  /** Stand-out screen threshold, default 35 (framework §7.2 S1). */
  standOutMin?: number;
  /** DataConfidence ranking floor, default 0.35 (framework §7.2 D1). */
  dcMin?: number;
}

/**
 * DealScore dimension weights (framework §7.1). DataConfidence is NOT a
 * weighted term — it is the (0.5 + 0.5·DC) multiplier on the composite.
 */
export interface DimensionWeights {
  aq: number;
  cp: number;
  so: number;
}

export const DEFAULT_DIMENSION_WEIGHTS: DimensionWeights = {
  aq: 0.4,
  cp: 0.3,
  so: 0.3,
};

// ---------------------------------------------------------------------------
// Canonical scoring model (docs/evaluation-framework.md).
// AcquisitionQuality / CloseProbability / StandOutQuality, qualified by a
// DataConfidence multiplier. Every number carries an evidence trail (§7.5).
// ---------------------------------------------------------------------------

export type DimensionId = "aq" | "cp" | "so";

export type PillarId =
  | "aq.fin"
  | "aq.dur"
  | "aq.mkt"
  | "aq.ops"
  | "aq.legal"
  | "cp" // CP has factors directly under the dimension (framework §4)
  | "so.tech"
  | "so.diff"
  | "so.story";

/** Data availability class per framework §1.3 (class C is never scored). */
export type AvailabilityClass = "A" | "B" | "A/B";

export type FlagSeverity = "gate" | "cap" | "warn";

/** A red flag raised by the engine: gate, cap or warning (framework §2.4). */
export interface ScoreFlag {
  /** Stable id, e.g. "G1", "S1", "D1", "cap.aq.profit_trend_decline". */
  id: string;
  severity: FlagSeverity;
  label: string;
  /** Human-readable explanation with the triggering evidence gist. */
  detail: string;
  /** Factor that raised the flag, when factor-scoped. */
  signalId?: string;
}

/** Evidence trail for one factor instance (framework §7.5 contract). */
export interface FactorEvidence {
  signalId: string;
  dimension: DimensionId;
  pillar: PillarId;
  label: string;
  /** Raw inputs the factor consumed. */
  inputs: Record<string, unknown>;
  /** Derived value the anchors/ladder scored (e.g. age 63). */
  value?: number | string;
  /** 0..100, after factor-level caps. */
  score: number;
  /** Declared weight within its pillar (CP: within the dimension). */
  weight: number;
  /** Post-renormalization weight actually applied within its pillar. */
  effectiveWeight: number;
  /** Points contributed to the pillar score (effectiveWeight × score). */
  contribution: number;
  /** Per-factor confidence c ∈ [0,1] (framework §6.1). */
  confidence: number;
  reason: string;
  provenance: Provenance[];
  /** Ids of flags this factor raised. */
  flags: string[];
  /** True when the value is an estimate rather than an observation. */
  estimated?: boolean;
  /** [low, high] interval for estimated values (scored at the point). */
  interval?: [number, number];
  estimationMethod?: string;
}

export interface PillarScore {
  id: PillarId;
  label: string;
  /** Declared weight within its dimension. */
  weight: number;
  /** Post-renormalization weight applied within the dimension. */
  effectiveWeight: number;
  /** 0..100 over available factors; after pillar-level caps. */
  score: number;
  /** DC contribution: Σ original factor weight × factor confidence (§6.3). */
  confidence: number;
  /** Fraction of the pillar's original factor weight that had data. */
  coverage: number;
  factorIds: string[];
}

export interface DimensionScore {
  id: DimensionId;
  label: string;
  /** Declared weight in the composite (§7.1). */
  weight: number;
  /** 0..100 over available pillars; after dimension-level caps. */
  score?: number;
  /** DC_dimension per §6.3 (original weights, missing contribute 0). */
  confidence: number;
  /** Fraction of the dimension's original weight that had data. */
  coverage: number;
  /** True when >40% of the dimension's weight is missing (§2.3). */
  lowCoverage: boolean;
  pillars: PillarScore[];
}

/**
 * Lifecycle status of a score result (framework §7.2, §9.1):
 * - ranked: gates passed, screens passed — participates in ranking
 * - screened_out: failed the PreScore screen (region/sector/size/age)
 * - disqualified: a hard gate fired (G1–G5)
 * - stand_out_fail: SO below the stand-out screen with adequate SO coverage
 * - enrich: DC below floor or a dimension LOW_COVERAGE — needs more data
 */
export type ScoreStatus =
  | "ranked"
  | "screened_out"
  | "disqualified"
  | "stand_out_fail"
  | "enrich";

export type Tier = "A" | "B" | "C" | "D";

/** Full scoring output for one company × thesis (framework §7). */
export interface DealScoreResult {
  status: ScoreStatus;
  /** One-line reason when status is not "ranked". */
  statusReason?: string;
  /** Final composite = round(raw × (0.5 + 0.5·DC)). Absent when gated. */
  dealScore?: number;
  /** Pre-confidence composite Σ weight×dimension. Absent when gated. */
  dealScoreRaw?: number;
  /** Tier A ≥75 / B 60–74 / C 45–59 / D <45 (§7.3). Absent when gated. */
  tier?: Tier;
  /** DataConfidence ∈ [0,1], two decimals (§6). */
  dataConfidence: number;
  dimensions: DimensionScore[];
  /** Flat evidence trail: one entry per factor with data (§7.5). */
  factors: FactorEvidence[];
  /** Gates, caps and warnings, ordered gate > cap > warn. */
  flags: ScoreFlag[];
  frameworkVersion: string;
  /** Thesis snapshot version (updatedAt) the score was computed under. */
  thesisVersion?: string;
  /** Scoring date used for all age/tenure math (determinism). */
  asOf: string;
}

/** Financial estimate when no filed accounts are available. */
export interface FinancialEstimate {
  revenueLowEur: number;
  revenueHighEur: number;
  netIncomeLowEur: number;
  netIncomeHighEur: number;
  basis: string;
}
