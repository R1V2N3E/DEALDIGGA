import type { NormalizedCompany, SourceId } from "@/lib/types";

/** What a connector is asked to find. Derived from a thesis/buy-box. */
export interface ConnectorSearchQuery {
  /** Countries the caller wants; already intersected with connector coverage. */
  countries: string[];
  /** NACE code prefixes, e.g. "43.22". */
  naceCodes: string[];
  keywords: string[];
  employeesMin?: number;
  employeesMax?: number;
  /** Soft cap on returned companies. */
  limit: number;
}

export interface ConnectorSearchResult {
  companies: NormalizedCompany[];
  /** Non-fatal problems encountered (per-request failures etc.). */
  warnings: string[];
}

export interface ConnectorHealth {
  ok: boolean;
  detail: string;
}

/**
 * Every registry source implements this interface; nothing outside
 * src/connectors talks to a registry directly.
 */
export interface Connector {
  id: SourceId;
  name: string;
  description: string;
  /** Countries this connector can search. */
  searchCountries: string[];
  /** Which data classes this source can deliver. */
  capabilities: string[];
  docsUrl: string;
  health(): Promise<ConnectorHealth>;
  search(query: ConnectorSearchQuery): Promise<ConnectorSearchResult>;
  /**
   * Fetch per-company detail (officers, financials, ownership). Returns a
   * partial NormalizedCompany with the same registryKey to merge in.
   */
  enrich?(company: NormalizedCompany): Promise<Partial<NormalizedCompany>>;
}
