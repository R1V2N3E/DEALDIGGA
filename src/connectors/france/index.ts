import type {
  FinancialYear,
  NormalizedCompany,
  Officer,
  Provenance,
} from "@/lib/types";
import type { Connector, ConnectorSearchQuery, ConnectorSearchResult } from "../types";
import { politeJson, qs } from "../http";
import { websiteFromEmail } from "../webscan";
import { FR_NAF_CODES } from "./naf-codes";
import { birthYearFrom } from "@/lib/format";

/**
 * France — three official no-key sources:
 *  - recherche-entreprises.api.gouv.fr: company search incl. directors with
 *    birth dates (the succession goldmine).
 *  - data.economie.gouv.fr "ratios_inpi_bce": filed INPI accounts with
 *    revenue, EBITDA (EBE), EBIT and net income by SIREN.
 *  - data.ademe.fr "liste-des-entreprises-rge-2" (P1-06): the RGE
 *    certified-installer directory — the one official open dataset carrying
 *    company websites/e-mails, keyed by SIRET. Used for website discovery
 *    because the registry itself publishes no contact fields; high overlap
 *    with building-trade cohorts (NAF 43.x). Entity match is by SIREN prefix
 *    of SIRET — a government identifier, not a name heuristic.
 */

const SEARCH_BASE = "https://recherche-entreprises.api.gouv.fr/search";
const RATIOS_BASE =
  "https://data.economie.gouv.fr/api/explore/v2.1/catalog/datasets/ratios_inpi_bce/records";
const RGE_BASE =
  "https://data.ademe.fr/data-fair/api/v1/datasets/liste-des-entreprises-rge-2/lines";
/** Charter §5.2: every fetch from this connector is pinned to these hosts. */
const HOSTS = ["recherche-entreprises.api.gouv.fr", "data.economie.gouv.fr", "data.ademe.fr"];

function get<T>(url: string, opts: { ttlMs?: number } = {}) {
  return politeJson<T>(url, { ...opts, allowedHosts: HOSTS });
}

/** INSEE workforce tranche code -> [min, max] employees. */
const TRANCHES: Record<string, [number, number]> = {
  "00": [0, 0],
  "01": [1, 2],
  "02": [3, 5],
  "03": [6, 9],
  "11": [10, 19],
  "12": [20, 49],
  "21": [50, 99],
  "22": [100, 199],
  "31": [200, 249],
  "32": [250, 499],
  "41": [500, 999],
  "42": [1000, 1999],
  "51": [2000, 4999],
  "52": [5000, 9999],
  "53": [10000, 999999],
};

function tranchesForRange(min?: number, max?: number): string[] {
  return Object.entries(TRANCHES)
    .filter(([, [lo, hi]]) => (max === undefined || lo <= max) && (min === undefined || hi >= min))
    .map(([code]) => code);
}

export function expandNafPrefix(prefix: string): string[] {
  const clean = prefix.trim().toUpperCase();
  return FR_NAF_CODES.filter((c) => c.startsWith(clean));
}

interface FrDirigeant {
  nom?: string;
  prenoms?: string;
  annee_de_naissance?: string;
  date_de_naissance?: string;
  qualite?: string;
  type_dirigeant?: string;
  denomination?: string;
}

interface FrResult {
  siren: string;
  nom_complet?: string;
  nom_raison_sociale?: string;
  activite_principale?: string;
  nature_juridique?: string;
  date_creation?: string;
  etat_administratif?: string;
  tranche_effectif_salarie?: string;
  annee_tranche_effectif_salarie?: string;
  categorie_entreprise?: string;
  dirigeants?: FrDirigeant[];
  siege?: {
    adresse?: string;
    code_postal?: string;
    libelle_commune?: string;
    departement?: string;
  };
  finances?: Record<string, { ca?: number; resultat_net?: number }>;
}

interface FrSearchResponse {
  results?: FrResult[];
  total_results?: number;
}

function prov(ref: string): Provenance {
  return { source: "recherche-entreprises", ref, fetchedAt: new Date().toISOString() };
}

function officersFrom(r: FrResult, ref: string): { list: Officer[]; prov: Provenance } | undefined {
  const seen = new Set<string>();
  const list: Officer[] = [];
  for (const d of r.dirigeants ?? []) {
    if (d.type_dirigeant === "personne morale") {
      // Corporate director: relevant for group detection, keep with its name.
      const name = d.denomination ?? "Corporate entity";
      if (seen.has(name)) continue;
      seen.add(name);
      list.push({ name, role: d.qualite ?? "Corporate director", active: true });
      continue;
    }
    const cleanNom = (d.nom ?? "").replace(/\s*\(.*\)$/, "");
    const name = `${d.prenoms ?? ""} ${cleanNom}`.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    list.push({
      name,
      role: d.qualite ?? "Dirigeant",
      // GDPR minimization: keep the birth year only (charter §7.3.2).
      birthYear: birthYearFrom(d.date_de_naissance ?? d.annee_de_naissance ?? undefined),
      active: true,
    });
  }
  return list.length > 0 ? { list, prov: prov(ref) } : undefined;
}

function normalize(r: FrResult, ref: string): NormalizedCompany {
  const p = prov(ref);
  const tranche = r.tranche_effectif_salarie ? TRANCHES[r.tranche_effectif_salarie] : undefined;
  const corporateDirector = (r.dirigeants ?? []).some((d) => d.type_dirigeant === "personne morale");
  const financialYears: FinancialYear[] = Object.entries(r.finances ?? {})
    .map(([year, f]) => ({
      year: Number(year),
      currency: "EUR",
      revenue: f.ca,
      netIncome: f.resultat_net,
    }))
    .filter((f) => Number.isFinite(f.year));

  return {
    registryKey: `FR:${r.siren}`,
    country: "FR",
    name: { value: r.nom_complet ?? r.nom_raison_sociale ?? r.siren, prov: p },
    registryId: { value: r.siren, prov: p },
    legalForm: r.nature_juridique ? { value: r.nature_juridique, prov: p } : undefined,
    status: { value: r.etat_administratif === "A" ? "active" : "inactive", prov: p },
    address: {
      value: {
        line: r.siege?.adresse,
        postalCode: r.siege?.code_postal,
        city: r.siege?.libelle_commune,
        region: r.siege?.departement,
      },
      prov: p,
    },
    industry: r.activite_principale
      ? { value: { code: r.activite_principale, system: "NAF" }, prov: p }
      : undefined,
    incorporated: r.date_creation ? { value: r.date_creation, prov: p } : undefined,
    employees: tranche
      ? {
          value: {
            min: tranche[0],
            max: tranche[1],
            year: r.annee_tranche_effectif_salarie
              ? Number(r.annee_tranche_effectif_salarie)
              : undefined,
          },
          prov: p,
        }
      : undefined,
    description: r.categorie_entreprise
      ? { value: `INSEE size category: ${r.categorie_entreprise}`, prov: p }
      : undefined,
    ownership: { value: { inGroup: corporateDirector ? true : undefined }, prov: p },
    officers: officersFrom(r, ref),
    financials:
      financialYears.length > 0 ? { years: financialYears, prov: p } : undefined,
    registryUrl: `https://annuaire-entreprises.data.gouv.fr/entreprise/${r.siren}`,
  };
}

interface RatioRecord {
  siren?: string;
  date_cloture_exercice?: string;
  chiffre_d_affaires?: number;
  ebe?: number;
  ebit?: number;
  resultat_net?: number;
  /** Filed-ratio depth (P1-05) — published on the same INPI/BCE dataset. */
  autonomie_financiere?: number; // equity / balance-sheet total × 100
  poids_bfr_exploitation_sur_ca?: number; // working capital (BFR) / revenue × 100
  credit_clients_jours?: number; // DSO
  rotation_des_stocks_jours?: number; // DIO
  credit_fournisseurs_jours?: number; // DPO
  caf_sur_ca?: number; // cash flow (CAF) / revenue × 100
}

/** Ratio fields arrive as numbers or numeric strings; anything else → undefined. */
function num(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

interface RgeRecord {
  siret?: string;
  nom_entreprise?: string;
  site_internet?: string;
  email?: string;
}

/**
 * Hosts that are a web PRESENCE but not the company's own website: social
 * profiles, and directory/certifier profile pages the RGE dataset sometimes
 * carries in site_internet (webscanning those would attribute third-party
 * directory content to the company).
 */
const NON_WEBSITE_HOSTS =
  /(?:^|\.|\/\/)(?:(facebook|instagram|linkedin|twitter|x)\.com|(qualit-enr|qualibat|qualifelec)\.(org|com|fr)|pagesjaunes\.fr|france-renov\.gouv\.fr)(\/|$)/i;

/** Exported for tests. */
export function cleanRgeWebsite(raw: string | undefined): string | undefined {
  const v = (raw ?? "").trim();
  if (!v || !v.includes(".") || /\s/.test(v)) return undefined;
  if (NON_WEBSITE_HOSTS.test(v)) return undefined;
  return v;
}

/**
 * Website discovery via the ADEME RGE directory (P1-06). Returns the first
 * usable website — or, failing that, business e-mail — published for any
 * establishment (SIRET) of the SIREN. E-mails on generic mailbox domains are
 * NOT stored (GDPR minimization: they identify a person's mailbox and cannot
 * yield a company website).
 */
async function rgeWebsiteLookup(
  siren: string,
): Promise<{ website?: string; email?: string; ref: string } | undefined> {
  const url = `${RGE_BASE}?${qs({
    size: 24,
    qs: `siret:${siren}*`,
    select: "siret,nom_entreprise,site_internet,email",
  })}`;
  const res = await get<{ results?: RgeRecord[] }>(url);
  if (res.status !== 200 || !res.data?.results) return undefined;
  // Defensive: the wildcard is a query-string search; re-check the identifier.
  const rows = res.data.results.filter((r) => r.siret?.startsWith(siren));
  for (const r of rows) {
    const website = cleanRgeWebsite(r.site_internet);
    if (website) return { website, ref: url };
  }
  for (const r of rows) {
    const email = (r.email ?? "").trim().toLowerCase();
    if (email && websiteFromEmail(email)) return { email, ref: url };
  }
  return undefined;
}

/**
 * Criteria-based live discovery (R-11): one faceted page against the
 * documented search API. NAF prefixes expand to the exact-code comma list
 * the API accepts (activite_principale), departments map to the documented
 * departement facet, headcount ranges to INSEE tranche codes. Active
 * companies only. Returns the page plus the API's honest total match count.
 */
export interface FranceDiscoveryQuery {
  /** NAF/NACE prefixes, e.g. "43" or "43.22" (expanded to exact NAF codes). */
  naceCodes?: string[];
  /** French département codes, e.g. "69" or "2A". */
  departments?: string[];
  employeesMin?: number;
  employeesMax?: number;
  /** Page size; default 10, capped at 20 (documented per_page ceiling 25). */
  limit?: number;
}

export async function discoverFranceCompanies(
  q: FranceDiscoveryQuery,
): Promise<{ companies: NormalizedCompany[]; total: number; warnings: string[] }> {
  const warnings: string[] = [];
  const limit = Math.min(Math.max(1, q.limit ?? 10), 20);

  const nafCodes = (q.naceCodes ?? []).flatMap(expandNafPrefix);
  if (q.naceCodes?.length && nafCodes.length === 0) {
    warnings.push(`no NAF codes match the prefix ${q.naceCodes.join(", ")}`);
    return { companies: [], total: 0, warnings };
  }
  const tranches = tranchesForRange(q.employeesMin, q.employeesMax);

  const params: Record<string, string | number | boolean | undefined> = {
    etat_administratif: "A",
    per_page: limit,
    page: 1,
    minimal: true,
    include: "siege,dirigeants,finances",
    activite_principale: nafCodes.length > 0 ? nafCodes.slice(0, 40).join(",") : undefined,
    departement: q.departments?.length ? q.departments.join(",") : undefined,
  };
  if (
    (q.employeesMin !== undefined || q.employeesMax !== undefined) &&
    tranches.length > 0 &&
    tranches.length < Object.keys(TRANCHES).length
  ) {
    params.tranche_effectif_salarie = tranches.join(",");
  }
  const url = `${SEARCH_BASE}?${qs(params)}`;
  const res = await get<FrSearchResponse>(url);
  if (res.status !== 200 || !res.data) {
    throw new Error(`recherche-entreprises discovery: HTTP ${res.status}`);
  }
  const companies = (res.data.results ?? []).map((r) => normalize(r, url));
  return { companies, total: res.data.total_results ?? companies.length, warnings };
}

/**
 * Research lookup (R-08b): live name search without the thesis-driven
 * active-only / headcount pre-filters — a researched company may be in any
 * administrative state.
 */
export async function searchFranceByName(name: string, limit = 8): Promise<NormalizedCompany[]> {
  const url = `${SEARCH_BASE}?${qs({
    q: name,
    per_page: Math.min(Math.max(1, limit), 25),
    page: 1,
    minimal: true,
    include: "siege,dirigeants,finances",
  })}`;
  const res = await get<FrSearchResponse>(url);
  if (res.status !== 200 || !res.data) throw new Error(`recherche-entreprises name search: HTTP ${res.status}`);
  return (res.data.results ?? []).map((r) => normalize(r, url));
}

/** Fetch one company by SIREN (the id behind "FR:<siren>") via the search API. */
export async function fetchFranceCompany(siren: string): Promise<NormalizedCompany | null> {
  const url = `${SEARCH_BASE}?${qs({
    q: siren,
    per_page: 5,
    minimal: true,
    include: "siege,dirigeants,finances",
  })}`;
  const res = await get<FrSearchResponse>(url);
  if (res.status !== 200 || !res.data) throw new Error(`recherche-entreprises SIREN lookup: HTTP ${res.status}`);
  const hit = (res.data.results ?? []).find((r) => r.siren === siren);
  return hit ? normalize(hit, url) : null;
}

export const franceConnector: Connector = {
  id: "recherche-entreprises",
  name: "Recherche d'entreprises (France)",
  description:
    "Official French company search. Directors with birth dates in search results; filed INPI accounts (revenue, EBE, EBIT, net income) joined per SIREN; website discovery via the ADEME RGE installer directory.",
  searchCountries: ["FR"],
  capabilities: ["search", "officers", "financials", "employees", "website discovery"],
  docsUrl: "https://recherche-entreprises.api.gouv.fr/docs/",

  async health() {
    const res = await get<FrSearchResponse>(
      `${SEARCH_BASE}?${qs({ q: "test", per_page: 1 })}`,
      { ttlMs: 60_000 },
    );
    return res.status === 200
      ? { ok: true, detail: "Search API reachable" }
      : { ok: false, detail: `HTTP ${res.status}` };
  },

  async search(query: ConnectorSearchQuery): Promise<ConnectorSearchResult> {
    const warnings: string[] = [];
    const out = new Map<string, NormalizedCompany>();

    const nafCodes = query.naceCodes.flatMap(expandNafPrefix);
    const tranches = tranchesForRange(query.employeesMin, query.employeesMax);
    // Documented page-size ceiling is 25 (per_page); deeper result sets are
    // reached via the page parameter. The API documents 7 req/s — politeFetch
    // runs ≤ ~3/s, so a multi-page series stays well inside the allowance.
    const PER_PAGE = 25;
    // Unknown headcount ("NN") would be excluded by the tranche filter; that
    // is intentional: for screening we prefer companies with known size.
    const baseParams: Record<string, string | number | boolean | undefined> = {
      etat_administratif: "A",
      per_page: PER_PAGE,
      minimal: true,
      include: "siege,dirigeants,finances",
    };
    if (tranches.length > 0 && tranches.length < Object.keys(TRANCHES).length) {
      baseParams.tranche_effectif_salarie = tranches.join(",");
    }

    const requests: Record<string, string | number | boolean | undefined>[] = [];
    if (nafCodes.length > 0) {
      // API accepts comma-separated exact NAF codes.
      requests.push({ ...baseParams, activite_principale: nafCodes.slice(0, 40).join(",") });
    }
    if (requests.length === 0 || query.keywords.length > 0) {
      for (const kw of query.keywords.slice(0, 2)) {
        requests.push({ ...baseParams, q: kw });
      }
    }
    if (requests.length === 0) return { companies: [], warnings };

    const maxPages = Math.max(1, Math.ceil(query.limit / PER_PAGE));
    for (const params of requests) {
      for (let page = 1; page <= maxPages && out.size < query.limit; page++) {
        const url = `${SEARCH_BASE}?${qs({ ...params, page })}`;
        const res = await get<FrSearchResponse>(url);
        if (res.status !== 200 || !res.data) {
          warnings.push(`recherche-entreprises p${page}: HTTP ${res.status}`);
          break;
        }
        const results = res.data.results ?? [];
        for (const r of results) {
          if (out.size >= query.limit) break;
          const c = normalize(r, url);
          out.set(c.registryKey, c);
        }
        if (results.length < PER_PAGE) break; // result set exhausted
      }
    }
    return { companies: [...out.values()], warnings };
  },

  async enrich(company: NormalizedCompany): Promise<Partial<NormalizedCompany>> {
    const siren = company.registryId?.value;
    if (!siren) return {};
    const patch: Partial<NormalizedCompany> = {};

    const where = encodeURIComponent(`siren="${siren}"`);
    const order = encodeURIComponent("date_cloture_exercice desc");
    const url = `${RATIOS_BASE}?where=${where}&order_by=${order}&limit=4`;
    const res = await get<{ results?: RatioRecord[] }>(url);
    if (res.status === 200 && res.data?.results?.length) {
      const byYear = new Map<number, FinancialYear>();
      for (const r of res.data.results) {
        const year = r.date_cloture_exercice ? Number(r.date_cloture_exercice.slice(0, 4)) : NaN;
        if (!Number.isFinite(year) || byYear.has(year)) continue;
        byYear.set(year, {
          year,
          currency: "EUR",
          revenue: num(r.chiffre_d_affaires),
          ebitda: num(r.ebe),
          ebit: num(r.ebit),
          netIncome: num(r.resultat_net),
          equityRatioPct: num(r.autonomie_financiere),
          bfrPctRevenue: num(r.poids_bfr_exploitation_sur_ca),
          receivableDays: num(r.credit_clients_jours),
          inventoryDays: num(r.rotation_des_stocks_jours),
          payableDays: num(r.credit_fournisseurs_jours),
          cafPctRevenue: num(r.caf_sur_ca),
        });
      }
      if (byYear.size > 0) {
        patch.financials = {
          years: [...byYear.values()].sort((a, b) => b.year - a.year),
          prov: { source: "recherche-entreprises", ref: url, fetchedAt: new Date().toISOString() },
        };
      }
    }

    // Website discovery (P1-06): only when the record has no site and no
    // e-mail domain to derive one from — the registry publishes neither.
    if (!company.website?.value && !websiteFromEmail(company.email?.value)) {
      try {
        const found = await rgeWebsiteLookup(siren);
        if (found?.website) {
          patch.website = {
            value: found.website,
            prov: { source: "ademe-rge", ref: found.ref, fetchedAt: new Date().toISOString() },
          };
        } else if (found?.email) {
          patch.email = {
            value: found.email,
            prov: { source: "ademe-rge", ref: found.ref, fetchedAt: new Date().toISOString() },
          };
        }
      } catch {
        // best-effort: discovery failure must not block the ratio depth
      }
    }

    return patch;
  },
};
