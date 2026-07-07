import type { NormalizedCompany, Provenance } from "@/lib/types";
import type { Connector, ConnectorSearchQuery, ConnectorSearchResult } from "../types";
import { politeJson, qs } from "../http";

/**
 * GLEIF — Global LEI Foundation open API. No key. Worldwide coverage; the
 * workhorse for DACH where the national registers have no open API. Delivers
 * legal identity, register number (e.g. "HRB 107565"), and ownership
 * relationships. "Reporting exception: NATURAL_PERSONS" is a strong
 * owner-operated signal.
 * Docs: https://www.gleif.org/en/lei-data/gleif-api
 */

const BASE = "https://api.gleif.org/api/v1";
/** Charter §5.2: every fetch from this connector is pinned to these hosts. */
const HOSTS = ["api.gleif.org"];

function get<T>(url: string, opts: { ttlMs?: number } = {}) {
  return politeJson<T>(url, { ...opts, allowedHosts: HOSTS });
}

interface GleifRecord {
  id: string;
  attributes?: {
    lei?: string;
    entity?: {
      legalName?: { name?: string };
      legalAddress?: {
        addressLines?: string[];
        city?: string;
        region?: string;
        country?: string;
        postalCode?: string;
      };
      registeredAs?: string;
      legalForm?: { id?: string };
      status?: string;
      creationDate?: string;
      category?: string;
    };
  };
}

interface GleifResponse {
  data?: GleifRecord[];
  meta?: { pagination?: { total?: number } };
}

/** Common ELF legal-form codes we can label nicely (subset). */
const ELF_LABELS: Record<string, string> = {
  "2HBR": "GmbH (DE)",
  "6QQB": "AG (DE)",
  FR40: "GmbH & Co. KG (DE)",
  V6XE: "e.K. (DE)",
  AXSB: "SARL (FR)",
  "6X6Z": "SAS (FR)",
  MVII: "GmbH (CH)",
  FLNB: "AG (CH)",
  ONF1: "GmbH (AT)",
  EQOV: "AG (AT)",
};

function prov(ref: string): Provenance {
  return { source: "gleif", ref, fetchedAt: new Date().toISOString() };
}

function registryUrlFor(country: string, registeredAs: string | undefined, name: string): string | undefined {
  if (country === "DE") {
    return `https://www.unternehmensregister.de/ureg/result.html?submitaction=language&language=en&searchRegisterNumber=${encodeURIComponent(registeredAs ?? name)}`;
  }
  if (country === "CH") {
    return `https://www.zefix.ch/en/search/entity/list?name=${encodeURIComponent(name)}`;
  }
  if (country === "AT") {
    return `https://firmen.wko.at/suche/?firma=${encodeURIComponent(name)}`;
  }
  return undefined;
}

function normalize(r: GleifRecord, ref: string): NormalizedCompany | null {
  const e = r.attributes?.entity;
  const lei = r.attributes?.lei ?? r.id;
  const name = e?.legalName?.name;
  const country = e?.legalAddress?.country;
  if (!name || !country || !lei) return null;
  const p = prov(ref);
  const legalFormId = e?.legalForm?.id;
  return {
    registryKey: `LEI:${lei}`,
    country,
    name: { value: name, prov: p },
    lei: { value: lei, prov: p },
    registryId: e?.registeredAs ? { value: e.registeredAs, prov: p } : undefined,
    legalForm: legalFormId
      ? { value: ELF_LABELS[legalFormId] ?? legalFormId, prov: p }
      : undefined,
    status: { value: e?.status === "ACTIVE" ? "active" : "inactive", prov: p },
    address: {
      value: {
        line: e?.legalAddress?.addressLines?.join(", "),
        postalCode: e?.legalAddress?.postalCode,
        city: e?.legalAddress?.city,
        region: e?.legalAddress?.region,
      },
      prov: p,
    },
    incorporated: e?.creationDate ? { value: e.creationDate.slice(0, 10), prov: p } : undefined,
    registryUrl: registryUrlFor(country, e?.registeredAs, name) ?? `https://search.gleif.org/#/record/${lei}`,
  };
}

interface ExceptionResponse {
  data?: { attributes?: { reason?: string; category?: string } };
}

interface ParentResponse {
  data?: { attributes?: { entity?: { legalName?: { name?: string } } } };
}

/**
 * Criteria-based live discovery (R-11): one filtered page per country
 * against the documented lei-records filters. GLEIF's capability is honest
 * but narrow — country + entity category (+ optional fulltext keyword);
 * LEI records carry NO industry or headcount facets, so the aggregator
 * skips this source when such criteria must hold (never pretend coverage).
 * Returns the page plus the API's honest total match count per country.
 */
export interface GleifDiscoveryQuery {
  /** ISO-3166 alpha-2 legal-address countries (required — the db is global). */
  countries: string[];
  /** Optional fulltext keyword (name fragments). */
  keyword?: string;
  /** Page size per country; default 10, capped at 20. */
  limit?: number;
}

export async function discoverGleifCompanies(
  q: GleifDiscoveryQuery,
): Promise<{ companies: NormalizedCompany[]; total: number; warnings: string[] }> {
  const warnings: string[] = [];
  const limit = Math.min(Math.max(1, q.limit ?? 10), 20);
  const out = new Map<string, NormalizedCompany>();
  let total = 0;

  for (const country of q.countries.slice(0, 4).map((c) => c.toUpperCase())) {
    const params: Record<string, string | number | undefined> = {
      "filter[entity.legalAddress.country]": country,
      "filter[entity.status]": "ACTIVE",
      // Operating legal entities only — funds and branches are not
      // acquisition targets.
      "filter[entity.category]": "GENERAL",
      "page[size]": limit,
      "page[number]": 1,
    };
    if (q.keyword) params["filter[fulltext]"] = q.keyword;
    const url = `${BASE}/lei-records?${qs(params)}`;
    const res = await get<GleifResponse>(url);
    if (res.status !== 200 || !res.data) {
      warnings.push(`gleif discovery ${country}: HTTP ${res.status}`);
      continue;
    }
    total += res.data.meta?.pagination?.total ?? res.data.data?.length ?? 0;
    for (const rec of res.data.data ?? []) {
      const c = normalize(rec, url);
      if (c) out.set(c.registryKey, c);
    }
  }
  return { companies: [...out.values()], total, warnings };
}

/**
 * Research lookup (R-08b): one fulltext page, optionally narrowed to a
 * country set client-side (the fulltext filter alone keeps recall high; the
 * page is small enough to filter locally).
 */
export async function searchGleifByName(
  name: string,
  opts: { limit?: number; countries?: string[] } = {},
): Promise<NormalizedCompany[]> {
  const limit = Math.min(Math.max(1, opts.limit ?? 8), 50);
  const url = `${BASE}/lei-records?${qs({
    "filter[fulltext]": name,
    "page[size]": Math.min(limit * 2, 50),
    "page[number]": 1,
  })}`;
  const res = await get<GleifResponse>(url);
  if (res.status !== 200 || !res.data) throw new Error(`gleif name search: HTTP ${res.status}`);
  let out = (res.data.data ?? [])
    .map((r) => normalize(r, url))
    .filter((c): c is NormalizedCompany => c !== null);
  if (opts.countries?.length) {
    const wanted = new Set(opts.countries.map((c) => c.toUpperCase()));
    out = out.filter((c) => wanted.has(c.country));
  }
  return out.slice(0, limit);
}

/**
 * Discover a company's LEI from its national registry id (brreg orgnr,
 * SIREN, CVR, …). GLEIF's registeredAs filter needs the exact stored
 * format (e.g. "923 609 016" for NO), so we query fulltext + country and
 * verify the hit by comparing digit-normalized registeredAs against the id.
 * Only ids that are digits-only and nationally unique qualify — German
 * "HRB 12345" designations are ambiguous across courts and stay out.
 */
export async function findGleifByRegistryId(
  country: string,
  registryId: string | undefined,
): Promise<NormalizedCompany | null> {
  const id = registryId?.replace(/\s+/g, "") ?? "";
  if (!/^\d{6,}$/.test(id) || !country) return null;
  const url = `${BASE}/lei-records?${qs({
    "filter[fulltext]": id,
    "filter[entity.legalAddress.country]": country.toUpperCase(),
    "page[size]": 5,
  })}`;
  const res = await get<GleifResponse>(url);
  if (res.status !== 200 || !res.data) return null;
  const hits = (res.data.data ?? []).filter(
    (r) => (r.attributes?.entity?.registeredAs ?? "").replace(/\D/g, "") === id,
  );
  // Lapsed LEIs coexist with re-issued ones; prefer the ACTIVE entity.
  const best =
    hits.find((r) => r.attributes?.entity?.status === "ACTIVE") ?? hits[0];
  return best ? normalize(best, url) : null;
}

/** Fetch one record by LEI (the id behind "LEI:<lei>"). */
export async function fetchGleifCompany(lei: string): Promise<NormalizedCompany | null> {
  const url = `${BASE}/lei-records/${encodeURIComponent(lei)}`;
  const res = await get<{ data?: GleifRecord }>(url);
  if (res.status === 404) return null;
  if (res.status !== 200 || !res.data?.data) throw new Error(`gleif LEI lookup: HTTP ${res.status}`);
  return normalize(res.data.data, url);
}

export const gleifConnector: Connector = {
  id: "gleif",
  name: "GLEIF LEI Registry (global)",
  description:
    "Global Legal Entity Identifier database. Primary DACH source: legal identity, local register number, and ownership structure (owner-operated vs. group).",
  searchCountries: ["DE", "AT", "CH", "LU", "NL", "BE", "IT", "ES", "PL", "CZ", "SE", "FI", "DK", "NO", "FR", "GB", "US", "IE", "PT"],
  capabilities: ["search", "ownership", "identity"],
  docsUrl: "https://www.gleif.org/en/lei-data/gleif-api",

  async health() {
    const res = await get<GleifResponse>(
      `${BASE}/lei-records?${qs({ "page[size]": 1 })}`,
      { ttlMs: 60_000 },
    );
    return res.status === 200
      ? { ok: true, detail: "LEI API reachable" }
      : { ok: false, detail: `HTTP ${res.status}` };
  },

  async search(query: ConnectorSearchQuery): Promise<ConnectorSearchResult> {
    const warnings: string[] = [];
    const out = new Map<string, NormalizedCompany>();
    const keywords = query.keywords.length > 0 ? query.keywords : [""];
    // Documented page[size] maximum is 200; deeper sets via page[number].
    // The API documents 60 req/min — the politeFetch 1 req/s default fits.
    const perRequest = Math.min(
      200,
      Math.max(10, Math.ceil(query.limit / (query.countries.length * Math.max(1, keywords.length)))),
    );
    const maxPages = Math.max(1, Math.ceil(query.limit / (query.countries.length * perRequest)));

    for (const country of query.countries) {
      for (const kw of keywords.slice(0, 3)) {
        for (let page = 1; page <= maxPages && out.size < query.limit; page++) {
          const params: Record<string, string | number | undefined> = {
            "filter[entity.legalAddress.country]": country,
            "filter[entity.status]": "ACTIVE",
            "page[size]": perRequest,
            "page[number]": page,
          };
          if (kw) params["filter[fulltext]"] = kw;
          const url = `${BASE}/lei-records?${qs(params)}`;
          const res = await get<GleifResponse>(url);
          if (res.status !== 200 || !res.data) {
            warnings.push(`gleif ${country}/${kw || "*"} p${page}: HTTP ${res.status}`);
            break;
          }
          const batch = res.data.data ?? [];
          for (const rec of batch) {
            if (out.size >= query.limit) break;
            const c = normalize(rec, url);
            if (c) out.set(c.registryKey, c);
          }
          if (batch.length < perRequest) break; // result set exhausted
        }
        if (out.size >= query.limit) break;
      }
    }
    return { companies: [...out.values()], warnings };
  },

  async enrich(company: NormalizedCompany): Promise<Partial<NormalizedCompany>> {
    let lei = company.lei?.value;
    // Records ingested from a national register carry no LEI — discover it
    // from the registry id so GLEIF ownership data attaches to them too.
    const patch: Partial<NormalizedCompany> = {};
    if (!lei) {
      const found = await findGleifByRegistryId(company.country, company.registryId?.value);
      if (!found) return {};
      lei = found.lei?.value;
      patch.lei = found.lei;
    }
    if (!lei) return {};
    const excUrl = `${BASE}/lei-records/${lei}/direct-parent-reporting-exception`;
    const exc = await get<ExceptionResponse>(excUrl);
    if (exc.status === 200 && exc.data?.data?.attributes?.reason) {
      const reason = exc.data.data.attributes.reason;
      return {
        ...patch,
        ownership: {
          value: {
            inGroup: false,
            ownedByNaturalPersons: reason === "NATURAL_PERSONS",
          },
          prov: prov(excUrl),
        },
      };
    }
    const parentUrl = `${BASE}/lei-records/${lei}/direct-parent`;
    const parent = await get<ParentResponse>(parentUrl);
    if (parent.status === 200 && parent.data?.data?.attributes?.entity?.legalName?.name) {
      return {
        ...patch,
        ownership: {
          value: {
            inGroup: true,
            ownedByNaturalPersons: false,
            parentName: parent.data.data.attributes.entity.legalName.name,
          },
          prov: prov(parentUrl),
        },
      };
    }
    // A discovered LEI is real data even without relationship records.
    return patch;
  },
};
