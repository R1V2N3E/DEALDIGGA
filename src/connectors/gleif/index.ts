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
    const lei = company.lei?.value;
    if (!lei) return {};
    const excUrl = `${BASE}/lei-records/${lei}/direct-parent-reporting-exception`;
    const exc = await get<ExceptionResponse>(excUrl);
    if (exc.status === 200 && exc.data?.data?.attributes?.reason) {
      const reason = exc.data.data.attributes.reason;
      return {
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
    return {};
  },
};
