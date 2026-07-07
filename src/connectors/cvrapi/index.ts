import type { NormalizedCompany, Officer, Provenance } from "@/lib/types";
import type { Connector, ConnectorSearchQuery, ConnectorSearchResult } from "../types";
import { politeJson, qs } from "../http";

/**
 * Denmark — cvrapi.dk, a free lookup front for the Danish CVR register.
 * Lookup-style (one best match per query), so it complements rather than
 * replaces screening: we resolve a handful of keyword hits per scan.
 * Terms ask for an identifying User-Agent and modest volume; we cache hard
 * and cap lookups per scan.
 */

const BASE = "https://cvrapi.dk/api";
/** Charter §5.2: every fetch from this connector is pinned to these hosts. */
const HOSTS = ["cvrapi.dk"];

function get<T>(url: string, opts: { ttlMs?: number } = {}) {
  return politeJson<T>(url, { ...opts, allowedHosts: HOSTS });
}

interface CvrResponse {
  vat?: number;
  name?: string;
  address?: string;
  zipcode?: string;
  city?: string;
  email?: string;
  phone?: string;
  startdate?: string;
  enddate?: string | null;
  employees?: number | string | null;
  industrycode?: number;
  industrydesc?: string;
  companydesc?: string;
  owners?: { name?: string }[] | null;
  error?: string;
}

function prov(ref: string): Provenance {
  return { source: "cvrapi", ref, fetchedAt: new Date().toISOString() };
}

/** "16/10 - 1999" -> "1999-10-16" */
function parseDanishDate(s: string | undefined): string | undefined {
  if (!s) return undefined;
  const m = s.match(/(\d{1,2})\/(\d{1,2})\s*-\s*(\d{4})/);
  if (!m) return undefined;
  return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
}

function normalize(r: CvrResponse, ref: string): NormalizedCompany | null {
  if (!r.vat || !r.name) return null;
  const p = prov(ref);
  const employees =
    typeof r.employees === "number"
      ? { count: r.employees }
      : typeof r.employees === "string"
        ? (() => {
            const m = r.employees.match(/(\d+)\s*-\s*(\d+)/);
            return m ? { min: Number(m[1]), max: Number(m[2]) } : undefined;
          })()
        : undefined;
  const owners: Officer[] = (r.owners ?? [])
    .filter((o): o is { name: string } => Boolean(o.name))
    .map((o) => ({ name: o.name, role: "Registered owner", active: true }));

  return {
    registryKey: `DK:${r.vat}`,
    country: "DK",
    name: { value: r.name, prov: p },
    registryId: { value: String(r.vat), prov: p },
    legalForm: r.companydesc ? { value: r.companydesc, prov: p } : undefined,
    status: { value: r.enddate ? "inactive" : "active", prov: p },
    address: {
      value: { line: r.address, postalCode: r.zipcode, city: r.city },
      prov: p,
    },
    industry: r.industrycode
      ? { value: { code: String(r.industrycode), system: "DK", label: r.industrydesc }, prov: p }
      : undefined,
    incorporated: parseDanishDate(r.startdate) ? { value: parseDanishDate(r.startdate) as string, prov: p } : undefined,
    employees: employees ? { value: employees, prov: p } : undefined,
    email: r.email ? { value: r.email, prov: p } : undefined,
    phone: r.phone ? { value: r.phone, prov: p } : undefined,
    officers: owners.length > 0 ? { list: owners, prov: p } : undefined,
    registryUrl: `https://datacvr.virk.dk/enhed/virksomhed/${r.vat}`,
  };
}

/**
 * Research lookup (R-08b): cvrapi is a best-match lookup service, so a name
 * search yields at most one candidate. A miss is an empty list, never an
 * invented record.
 */
export async function searchCvrapiByName(name: string): Promise<NormalizedCompany[]> {
  const url = `${BASE}?${qs({ search: name, country: "dk" })}`;
  const res = await get<CvrResponse>(url, { ttlMs: 24 * 3600 * 1000 });
  if (res.status === 404) return [];
  if (res.status !== 200) throw new Error(`cvrapi name search: HTTP ${res.status}`);
  if (!res.data || res.data.error) return [];
  const c = normalize(res.data, url);
  return c ? [c] : [];
}

/** Fetch one company by CVR/VAT number (the id behind "DK:<vat>"). */
export async function fetchCvrapiCompany(vat: string): Promise<NormalizedCompany | null> {
  const url = `${BASE}?${qs({ search: vat, country: "dk" })}`;
  const res = await get<CvrResponse>(url, { ttlMs: 24 * 3600 * 1000 });
  if (res.status === 404) return null;
  if (res.status !== 200) throw new Error(`cvrapi lookup: HTTP ${res.status}`);
  if (!res.data || res.data.error) return null;
  const c = normalize(res.data, url);
  return c && String(res.data.vat) === vat ? c : null;
}

export const cvrapiConnector: Connector = {
  id: "cvrapi",
  name: "CVR via cvrapi.dk (Denmark)",
  description:
    "Danish register lookups: best-match company per keyword with owners, headcount and contact data. Low-volume by design per the service's fair-use terms.",
  searchCountries: ["DK"],
  capabilities: ["lookup", "owners", "employees", "contact"],
  docsUrl: "https://cvrapi.dk/documentation",

  async health() {
    const res = await get<CvrResponse>(`${BASE}?${qs({ search: "carlsberg", country: "dk" })}`, {
      ttlMs: 24 * 3600 * 1000,
    });
    return res.status === 200
      ? { ok: true, detail: "cvrapi.dk reachable" }
      : { ok: false, detail: `HTTP ${res.status}` };
  },

  async search(query: ConnectorSearchQuery): Promise<ConnectorSearchResult> {
    const warnings: string[] = [];
    const out = new Map<string, NormalizedCompany>();
    // Hard cap: this is a lookup API, not a screener.
    for (const kw of query.keywords.slice(0, 3)) {
      const url = `${BASE}?${qs({ search: kw, country: "dk" })}`;
      const res = await get<CvrResponse>(url, { ttlMs: 24 * 3600 * 1000 });
      if (res.status !== 200 || !res.data || res.data.error) {
        if (res.status !== 200) warnings.push(`cvrapi ${kw}: HTTP ${res.status}`);
        continue;
      }
      const c = normalize(res.data, url);
      if (c) out.set(c.registryKey, c);
    }
    return { companies: [...out.values()], warnings };
  },
};
