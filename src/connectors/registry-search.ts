import type { NormalizedCompany } from "@/lib/types";
import { fetchBrregCompany, searchBrregByName } from "./brreg";
import { fetchCvrapiCompany, searchCvrapiByName } from "./cvrapi";
import {
  fetchDeHandelsregisterCompany,
  PortalBlockedError,
  PortalBudgetError,
  searchDeHandelsregisterByName,
} from "./de-handelsregister";
import { fetchFranceCompany, searchFranceByName } from "./france";
import { fetchGleifCompany, searchGleifByName } from "./gleif";

/**
 * Cross-registry research lookups (R-08b): live name search across every
 * shipped connector and a fetch-by-registry-key path for ingesting one
 * chosen candidate. This module is the exported contract the AI agent's
 * registry_search / ingest_company tools consume — all fetching stays inside
 * the connector modules (politeFetch throttle/cache/SSRF, portal budget).
 *
 * No fabrication: empty result sets are empty; a source that cannot be
 * searched reports a typed outcome (budget_exhausted / blocked / error /
 * not_searched) instead of failing the whole search.
 */

export const REGISTRY_SEARCH_SOURCES = [
  "brreg",
  "recherche-entreprises",
  "cvrapi",
  "gleif",
  "de-handelsregister",
] as const;

export type RegistrySearchSourceId = (typeof REGISTRY_SEARCH_SOURCES)[number];

/** One live registry match, flattened for display and ingest proposals. */
export interface RegistryCandidate {
  source: RegistrySearchSourceId;
  registryKey: string;
  name: string;
  country: string;
  city?: string;
  addressLine?: string;
  postalCode?: string;
  legalForm?: string;
  status?: string;
  industry?: string;
  /** Human size hint where the source publishes one, e.g. "24 employees". */
  sizeHint?: string;
  registryUrl?: string;
  /** Human-followable provenance reference of the search hit. */
  sourceRef: string;
  fetchedAt: string;
}

export type RegistrySourceOutcome =
  | { source: RegistrySearchSourceId; ok: true; count: number; warnings?: string[] }
  | {
      source: RegistrySearchSourceId;
      ok: false;
      reason: "budget_exhausted" | "blocked" | "error" | "not_searched";
      detail: string;
    };

export interface RegistryNameSearchResult {
  candidates: RegistryCandidate[];
  sources: RegistrySourceOutcome[];
}

/** National-register coverage; GLEIF searches globally and is always asked. */
const SOURCE_COUNTRIES: Partial<Record<RegistrySearchSourceId, string[]>> = {
  brreg: ["NO"],
  "recherche-entreprises": ["FR"],
  cvrapi: ["DK"],
  "de-handelsregister": ["DE"],
};

/** Human size hint from a normalized employees field, if present. */
function sizeHintFrom(nc: NormalizedCompany): string | undefined {
  const e = nc.employees?.value;
  if (!e) return undefined;
  if (e.count !== undefined) return `${e.count} employees`;
  if (e.min !== undefined || e.max !== undefined) {
    return `${e.min ?? "?"}–${e.max ?? "?"} employees`;
  }
  return undefined;
}

export function candidateFromNormalized(
  nc: NormalizedCompany,
  source: RegistrySearchSourceId,
): RegistryCandidate {
  return {
    source,
    registryKey: nc.registryKey,
    name: nc.name.value,
    country: nc.country,
    city: nc.address?.value.city,
    addressLine: nc.address?.value.line,
    postalCode: nc.address?.value.postalCode,
    legalForm: nc.legalForm?.value,
    status: nc.status?.value,
    industry: nc.industry?.value.label ?? nc.industry?.value.code,
    sizeHint: sizeHintFrom(nc),
    registryUrl: nc.registryUrl,
    sourceRef: nc.name.prov.ref,
    fetchedAt: nc.name.prov.fetchedAt,
  };
}

function normForRank(name: string): string {
  return name
    .toLowerCase()
    .replace(/\b(gmbh|ag|as|asa|sas|sarl|sa|aps|a\/s|kg|co|ohg|ug|e\.k|srl|bv|ab|oy)\b/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Lower is better: exact normalized match, then prefix, then substring. */
function matchRank(candidate: string, query: string): number {
  const c = normForRank(candidate);
  const q = normForRank(query);
  if (!q || !c) return 3;
  if (c === q) return 0;
  if (c.startsWith(q)) return 1;
  if (c.includes(q)) return 2;
  return 3;
}

/** National issuing registries sort before the GLEIF aggregate at equal rank. */
function sourcePriority(source: RegistrySearchSourceId): number {
  return source === "gleif" ? 1 : 0;
}

export interface RegistryNameSearchParams {
  name: string;
  /** ISO-3166 alpha-2 filter; omit to search every source. */
  countries?: string[];
  /** Max candidates per source (default 6). */
  limit?: number;
}

/**
 * Live name search across all shipped registry connectors. Sources run
 * concurrently (each throttled per-host by politeFetch); per-source failures
 * and the German portal budget come back as typed outcomes, never as a
 * thrown error or invented data.
 */
export async function searchRegistriesByName(
  params: RegistryNameSearchParams,
): Promise<RegistryNameSearchResult> {
  const name = params.name.trim();
  const limit = Math.min(Math.max(1, params.limit ?? 6), 10);
  const countries = params.countries?.map((c) => c.toUpperCase());
  const wants = (source: RegistrySearchSourceId): boolean => {
    if (!countries || countries.length === 0) return true;
    const coverage = SOURCE_COUNTRIES[source];
    if (!coverage) return true; // gleif: global
    return coverage.some((c) => countries.includes(c));
  };

  const outcomes: RegistrySourceOutcome[] = [];
  const candidates: RegistryCandidate[] = [];

  const runPlain = async (
    source: RegistrySearchSourceId,
    search: () => Promise<NormalizedCompany[]>,
  ): Promise<void> => {
    if (!wants(source)) {
      outcomes.push({ source, ok: false, reason: "not_searched", detail: "country filter excludes this source" });
      return;
    }
    try {
      const found = await search();
      candidates.push(...found.slice(0, limit).map((nc) => candidateFromNormalized(nc, source)));
      outcomes.push({ source, ok: true, count: Math.min(found.length, limit) });
    } catch (err) {
      outcomes.push({ source, ok: false, reason: "error", detail: err instanceof Error ? err.message : String(err) });
    }
  };

  const runDe = async (): Promise<void> => {
    const source = "de-handelsregister" as const;
    if (!wants(source)) {
      outcomes.push({ source, ok: false, reason: "not_searched", detail: "country filter excludes this source" });
      return;
    }
    const res = await searchDeHandelsregisterByName(name, limit);
    if (!res.ok) {
      outcomes.push({ source, ok: false, reason: res.reason, detail: res.detail });
      return;
    }
    candidates.push(...res.companies.map((nc) => candidateFromNormalized(nc, source)));
    outcomes.push({
      source,
      ok: true,
      count: res.companies.length,
      warnings: res.warnings.length > 0 ? res.warnings : undefined,
    });
  };

  await Promise.all([
    runPlain("brreg", () => searchBrregByName(name, limit)),
    runPlain("recherche-entreprises", () => searchFranceByName(name, limit)),
    runPlain("cvrapi", () => searchCvrapiByName(name)),
    runPlain("gleif", () => searchGleifByName(name, { limit, countries })),
    runDe(),
  ]);

  // Dedupe by registry key, best match first; issuing registries beat GLEIF.
  const seen = new Set<string>();
  const ranked = candidates
    .sort(
      (a, b) =>
        matchRank(a.name, name) - matchRank(b.name, name) ||
        sourcePriority(a.source) - sourcePriority(b.source) ||
        a.name.localeCompare(b.name),
    )
    .filter((c) => {
      if (seen.has(c.registryKey)) return false;
      seen.add(c.registryKey);
      return true;
    });

  const order = new Map(REGISTRY_SEARCH_SOURCES.map((s, i) => [s, i] as const));
  outcomes.sort((a, b) => (order.get(a.source) ?? 9) - (order.get(b.source) ?? 9));
  return { candidates: ranked, sources: outcomes };
}

// ------------------------------------------------------------ fetch by key

export type RegistryFetchResult =
  | { ok: true; company: NormalizedCompany }
  | { ok: false; reason: "not_found" | "budget_exhausted" | "blocked" | "error"; detail: string };

/** registryKey prefix each source's keys must carry (sanity check on ingest). */
const KEY_PREFIX_BY_SOURCE: Record<RegistrySearchSourceId, string> = {
  brreg: "NO:",
  "recherche-entreprises": "FR:",
  cvrapi: "DK:",
  gleif: "LEI:",
  "de-handelsregister": "DE:",
};

/**
 * Fetch one company's full current record from its issuing source by
 * registry key — the ingest path behind the agent's ingest_company action.
 * Typed results only; the German portal budget surfaces as budget_exhausted.
 */
export async function fetchRegistryCompany(
  source: RegistrySearchSourceId,
  registryKey: string,
): Promise<RegistryFetchResult> {
  const prefix = KEY_PREFIX_BY_SOURCE[source];
  if (!prefix || !registryKey.startsWith(prefix)) {
    return { ok: false, reason: "error", detail: `registry key ${registryKey} does not belong to ${source}` };
  }
  const id = registryKey.slice(prefix.length);
  try {
    let nc: NormalizedCompany | null;
    switch (source) {
      case "brreg":
        nc = await fetchBrregCompany(id);
        break;
      case "recherche-entreprises":
        nc = await fetchFranceCompany(id);
        break;
      case "cvrapi":
        nc = await fetchCvrapiCompany(id);
        break;
      case "gleif":
        nc = await fetchGleifCompany(id);
        break;
      case "de-handelsregister":
        nc = await fetchDeHandelsregisterCompany(registryKey);
        break;
    }
    if (!nc) return { ok: false, reason: "not_found", detail: `${registryKey} not found at ${source}` };
    if (nc.registryKey !== registryKey) {
      // Identity mismatch — refuse rather than ingest the wrong company.
      return { ok: false, reason: "not_found", detail: `${source} returned ${nc.registryKey}, expected ${registryKey}` };
    }
    return { ok: true, company: nc };
  } catch (err) {
    if (err instanceof PortalBudgetError) return { ok: false, reason: "budget_exhausted", detail: err.message };
    if (err instanceof PortalBlockedError) return { ok: false, reason: "blocked", detail: err.message };
    return { ok: false, reason: "error", detail: err instanceof Error ? err.message : String(err) };
  }
}
