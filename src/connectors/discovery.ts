import type { NormalizedCompany } from "@/lib/types";
import { discoverBrregCompanies } from "./brreg";
import { discoverFranceCompanies } from "./france";
import { discoverGleifCompanies } from "./gleif";
import {
  candidateFromNormalized,
  REGISTRY_SEARCH_SOURCES,
  type RegistryCandidate,
  type RegistrySearchSourceId,
} from "./registry-search";

/**
 * Cross-registry criteria-based discovery (R-11): find companies that are
 * NOT in the local database yet by industry (NACE prefix), country/region
 * and size class — the live counterpart of the local screener. This module
 * is the exported contract behind the agent's discover_companies tool; all
 * fetching stays inside the connector modules (politeFetch throttle/cache).
 *
 * Capability honesty is the contract: a source that cannot honor the
 * requested criteria is reported as skipped WITH ITS REASON — results never
 * silently ignore a filter. cvrapi (best-match lookup service) and the
 * German register portal (no facets; 40/h ToS budget reserved for record
 * fetches) can never discover by criteria and always report why. Empty
 * result sets are empty; nothing is fabricated.
 */

export interface DiscoveryCriteria {
  /** ISO-3166 alpha-2 countries; omit to ask every capable source. */
  countries?: string[];
  /** NACE/NAF code prefixes, e.g. "43" or "43.22". */
  naceCodes?: string[];
  /**
   * Region code, mapped per source: 4-digit Norwegian kommunenummer for
   * brreg, 2–3 char French département code for recherche-entreprises.
   */
  region?: string;
  employeesMin?: number;
  employeesMax?: number;
  /** Free-text keyword — used only where a fulltext facet exists (GLEIF). */
  keyword?: string;
  /** Max candidates per source; default 10, capped at 20. */
  limitPerSource?: number;
}

export type DiscoverySourceOutcome =
  | {
      source: RegistrySearchSourceId;
      ok: true;
      /** Candidates returned (capped page). */
      count: number;
      /** The registry's own total match count — honest, may exceed count. */
      total: number;
      warnings?: string[];
    }
  | {
      source: RegistrySearchSourceId;
      ok: false;
      reason: "unsupported" | "not_searched" | "error";
      detail: string;
    };

export interface DiscoveryResult {
  candidates: RegistryCandidate[];
  sources: DiscoverySourceOutcome[];
}

/** National coverage of the faceted-discovery-capable sources. */
const DISCOVERY_COUNTRIES: Partial<Record<RegistrySearchSourceId, string[]>> = {
  brreg: ["NO"],
  "recherche-entreprises": ["FR"],
};

const NO_KOMMUNE = /^\d{4}$/;
const FR_DEPARTEMENT = /^(\d{2,3}|2A|2B)$/i;

export async function discoverCompanies(criteria: DiscoveryCriteria): Promise<DiscoveryResult> {
  const limit = Math.min(Math.max(1, criteria.limitPerSource ?? 10), 20);
  const countries = criteria.countries?.map((c) => c.toUpperCase()).filter((c) => /^[A-Z]{2}$/.test(c));
  const wantsCountry = (source: RegistrySearchSourceId): boolean => {
    if (!countries || countries.length === 0) return true;
    const coverage = DISCOVERY_COUNTRIES[source];
    if (!coverage) return true;
    return coverage.some((c) => countries.includes(c));
  };

  const outcomes: DiscoverySourceOutcome[] = [];
  const candidates: RegistryCandidate[] = [];
  const skip = (
    source: RegistrySearchSourceId,
    reason: "unsupported" | "not_searched",
    detail: string,
  ) => outcomes.push({ source, ok: false, reason, detail });

  const run = async (
    source: RegistrySearchSourceId,
    fn: () => Promise<{ companies: NormalizedCompany[]; total: number; warnings: string[] }>,
  ): Promise<void> => {
    try {
      const res = await fn();
      candidates.push(...res.companies.slice(0, limit).map((nc) => candidateFromNormalized(nc, source)));
      outcomes.push({
        source,
        ok: true,
        count: Math.min(res.companies.length, limit),
        total: res.total,
        warnings: res.warnings.length > 0 ? res.warnings : undefined,
      });
    } catch (err) {
      outcomes.push({
        source,
        ok: false,
        reason: "error",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const tasks: Promise<void>[] = [];

  // ---- brreg (NO): NACE prefix + kommunenummer + headcount range ----
  if (!wantsCountry("brreg")) {
    skip("brreg", "not_searched", "country filter excludes Norway");
  } else {
    let kommunenummer: string[] | undefined;
    let regionWarning: string | undefined;
    if (criteria.region) {
      if (NO_KOMMUNE.test(criteria.region)) kommunenummer = [criteria.region];
      else regionWarning = `region "${criteria.region}" ignored — brreg filters by 4-digit kommunenummer`;
    }
    tasks.push(
      run("brreg", async () => {
        const res = await discoverBrregCompanies({
          naceCodes: criteria.naceCodes,
          kommunenummer,
          employeesMin: criteria.employeesMin,
          employeesMax: criteria.employeesMax,
          limit,
        });
        return regionWarning ? { ...res, warnings: [...res.warnings, regionWarning] } : res;
      }),
    );
  }

  // ---- recherche-entreprises (FR): NAF prefix + département + effectif ----
  if (!wantsCountry("recherche-entreprises")) {
    skip("recherche-entreprises", "not_searched", "country filter excludes France");
  } else {
    let departments: string[] | undefined;
    let regionWarning: string | undefined;
    if (criteria.region) {
      if (FR_DEPARTEMENT.test(criteria.region)) departments = [criteria.region.toUpperCase()];
      else regionWarning = `region "${criteria.region}" ignored — recherche-entreprises filters by département code`;
    }
    tasks.push(
      run("recherche-entreprises", async () => {
        const res = await discoverFranceCompanies({
          naceCodes: criteria.naceCodes,
          departments,
          employeesMin: criteria.employeesMin,
          employeesMax: criteria.employeesMax,
          limit,
        });
        return regionWarning ? { ...res, warnings: [...res.warnings, regionWarning] } : res;
      }),
    );
  }

  // ---- GLEIF (worldwide): country + category (+ fulltext keyword) ONLY ----
  // LEI records carry no industry or headcount facets: when such criteria
  // must hold, GLEIF is skipped with the reason instead of returning
  // results that silently ignore the filter.
  const gleifUnsupported: string[] = [];
  if (criteria.naceCodes?.length) gleifUnsupported.push("industry");
  if (criteria.employeesMin !== undefined || criteria.employeesMax !== undefined) {
    gleifUnsupported.push("size class");
  }
  if (criteria.region) gleifUnsupported.push("region");
  if (gleifUnsupported.length > 0) {
    skip(
      "gleif",
      "unsupported",
      `LEI records carry no ${gleifUnsupported.join("/")} facet — skipped rather than ignoring the filter`,
    );
  } else if (!countries || countries.length === 0) {
    skip("gleif", "not_searched", "worldwide LEI database needs a country filter to discover meaningfully");
  } else {
    tasks.push(
      run("gleif", () =>
        discoverGleifCompanies({ countries, keyword: criteria.keyword, limit }),
      ),
    );
  }

  // ---- sources without faceted discovery: always honest skips ----
  if (countries?.length && !countries.includes("DK")) {
    skip("cvrapi", "not_searched", "country filter excludes Denmark");
  } else {
    skip(
      "cvrapi",
      "unsupported",
      "cvrapi.dk is a best-match lookup service without industry/region/size facets — use a name search (registry_search) for Danish companies",
    );
  }
  if (countries?.length && !countries.includes("DE")) {
    skip("de-handelsregister", "not_searched", "country filter excludes Germany");
  } else {
    skip(
      "de-handelsregister",
      "unsupported",
      "the register portal offers no industry/region/size facets and its 40/h request budget is reserved for record fetches — use a name search (registry_search) for German companies",
    );
  }

  await Promise.all(tasks);

  // Order candidates by source (issuing registries first, GLEIF last) and
  // dedupe by registry key.
  const order = new Map(REGISTRY_SEARCH_SOURCES.map((s, i) => [s, i] as const));
  const seen = new Set<string>();
  const ranked = candidates
    .sort(
      (a, b) =>
        (a.source === "gleif" ? 1 : 0) - (b.source === "gleif" ? 1 : 0) ||
        (order.get(a.source) ?? 9) - (order.get(b.source) ?? 9) ||
        a.name.localeCompare(b.name),
    )
    .filter((c) => {
      if (seen.has(c.registryKey)) return false;
      seen.add(c.registryKey);
      return true;
    });

  outcomes.sort((a, b) => (order.get(a.source) ?? 9) - (order.get(b.source) ?? 9));
  return { candidates: ranked, sources: outcomes };
}
