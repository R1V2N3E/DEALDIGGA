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
  | "websignal";

/** Where a piece of data came from. Mandatory on every ingested field. */
export interface Provenance {
  source: SourceId;
  /** Human-followable reference: API URL or record locator. */
  ref: string;
  fetchedAt: string; // ISO timestamp
}

export interface FieldValue<T> {
  value: T;
  prov: Provenance;
}

export interface Officer {
  name: string;
  role: string;
  roleCode?: string;
  /** "1968", "1968-05" or "1968-05-04" depending on source granularity. */
  birthDate?: string;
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
  /** Deep link into the source registry UI. */
  registryUrl?: string;
}

/** A buy-box / acquisition thesis: everything the scorer needs. */
export interface BuyBox {
  countries: string[];
  /** NACE code prefixes, e.g. ["43.22", "25.6"]. */
  naceCodes: string[];
  keywords: string[];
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
  weights: ScoreWeights;
}

export interface ScoreWeights {
  fit: number;
  sellability: number;
  confidence: number;
}

export const DEFAULT_WEIGHTS: ScoreWeights = {
  fit: 0.45,
  sellability: 0.35,
  confidence: 0.2,
};

export type SignalGroup = "fit" | "sellability" | "confidence";

/** One explainable scoring signal, always with human-readable evidence. */
export interface ScoreSignal {
  key: string;
  group: SignalGroup;
  label: string;
  /** 0..100 */
  score: number;
  /** Relative weight inside its group (before renormalization). */
  weight: number;
  evidence: string;
  /** True when the underlying data was estimated rather than observed. */
  estimated?: boolean;
}

export interface ScoreResult {
  fit: number;
  sellability: number;
  confidence: number;
  composite: number;
  signals: ScoreSignal[];
}

/** Financial estimate when no filed accounts are available. */
export interface FinancialEstimate {
  revenueLowEur: number;
  revenueHighEur: number;
  netIncomeLowEur: number;
  netIncomeHighEur: number;
  basis: string;
}
