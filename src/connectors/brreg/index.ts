import type {
  FinancialYear,
  NormalizedCompany,
  Officer,
  Provenance,
} from "@/lib/types";
import type { Connector, ConnectorSearchQuery, ConnectorSearchResult } from "../types";
import { politeJson, qs } from "../http";
import { birthYearFrom } from "@/lib/format";

/**
 * Norway — Brønnøysundregistrene open API. No key, no registration.
 * Search supports NACE codes and employee ranges; per-company endpoints give
 * officers (with birth dates) and filed annual accounts.
 * Docs: https://data.brreg.no/enhetsregisteret/api/dokumentasjon/
 */

const BASE = "https://data.brreg.no/enhetsregisteret/api";
const REGNSKAP = "https://data.brreg.no/regnskapsregisteret/regnskap";
/** Charter §5.2: every fetch from this connector is pinned to these hosts. */
const HOSTS = ["data.brreg.no"];

function get<T>(url: string, opts: { ttlMs?: number } = {}) {
  return politeJson<T>(url, { ...opts, allowedHosts: HOSTS });
}

interface BrregEnhet {
  organisasjonsnummer: string;
  navn: string;
  organisasjonsform?: { kode?: string; beskrivelse?: string };
  hjemmeside?: string;
  epostadresse?: string;
  telefon?: string;
  mobil?: string;
  naeringskode1?: { kode?: string; beskrivelse?: string };
  antallAnsatte?: number;
  harRegistrertAntallAnsatte?: boolean;
  forretningsadresse?: {
    adresse?: string[];
    postnummer?: string;
    poststed?: string;
    kommune?: string;
  };
  stiftelsesdato?: string;
  registreringsdatoEnhetsregisteret?: string;
  konkurs?: boolean;
  underAvvikling?: boolean;
  erIKonsern?: boolean;
  vedtektsfestetFormaal?: string[];
  aktivitet?: string[];
}

interface BrregSearchResponse {
  _embedded?: { enheter?: BrregEnhet[] };
  page?: { totalElements?: number };
}

function prov(ref: string): Provenance {
  return { source: "brreg", ref, fetchedAt: new Date().toISOString() };
}

function normalize(e: BrregEnhet, ref: string): NormalizedCompany {
  const p = prov(ref);
  const active = !e.konkurs && !e.underAvvikling;
  const description = [...(e.aktivitet ?? []), ...(e.vedtektsfestetFormaal ?? [])]
    .join(" ")
    .trim();
  return {
    registryKey: `NO:${e.organisasjonsnummer}`,
    country: "NO",
    name: { value: e.navn, prov: p },
    registryId: { value: e.organisasjonsnummer, prov: p },
    legalForm: e.organisasjonsform?.kode ? { value: e.organisasjonsform.kode, prov: p } : undefined,
    status: { value: active ? "active" : "inactive", prov: p },
    address: {
      value: {
        line: e.forretningsadresse?.adresse?.join(", "),
        postalCode: e.forretningsadresse?.postnummer,
        city: e.forretningsadresse?.poststed,
        region: e.forretningsadresse?.kommune,
      },
      prov: p,
    },
    industry: e.naeringskode1?.kode
      ? {
          value: { code: e.naeringskode1.kode, system: "NACE", label: e.naeringskode1.beskrivelse },
          prov: p,
        }
      : undefined,
    incorporated: e.stiftelsesdato
      ? { value: e.stiftelsesdato, prov: p }
      : e.registreringsdatoEnhetsregisteret
        ? { value: e.registreringsdatoEnhetsregisteret, prov: p }
        : undefined,
    employees:
      e.harRegistrertAntallAnsatte && typeof e.antallAnsatte === "number"
        ? { value: { count: e.antallAnsatte }, prov: p }
        : undefined,
    website: e.hjemmeside ? { value: e.hjemmeside, prov: p } : undefined,
    email: e.epostadresse ? { value: e.epostadresse, prov: p } : undefined,
    phone: e.telefon ?? e.mobil ? { value: (e.telefon ?? e.mobil) as string, prov: p } : undefined,
    description: description ? { value: description, prov: p } : undefined,
    ownership:
      e.erIKonsern !== undefined ? { value: { inGroup: e.erIKonsern }, prov: p } : undefined,
    registryUrl: `https://virksomhet.brreg.no/nb/oppslag/enheter/${e.organisasjonsnummer}`,
  };
}

interface RollerResponse {
  rollegrupper?: {
    type?: { kode?: string; beskrivelse?: string };
    roller?: {
      type?: { kode?: string; beskrivelse?: string };
      person?: {
        fodselsdato?: string;
        navn?: { fornavn?: string; mellomnavn?: string; etternavn?: string };
        erDoed?: boolean;
      };
      avregistrert?: boolean;
    }[];
  }[];
}

interface RegnskapEntry {
  regnskapsperiode?: { fraDato?: string; tilDato?: string };
  valuta?: string;
  egenkapitalGjeld?: {
    egenkapital?: { sumEgenkapital?: number };
    gjeldOversikt?: { sumGjeld?: number };
    sumEgenkapitalGjeld?: number;
  };
  eiendeler?: { sumEiendeler?: number };
  resultatregnskapResultat?: {
    aarsresultat?: number;
    driftsresultat?: {
      driftsresultat?: number;
      driftsinntekter?: { sumDriftsinntekter?: number };
    };
  };
}

/**
 * Criteria-based live discovery (R-11): one faceted page against the
 * documented /enheter search. Filters map 1:1 onto documented parameters —
 * naeringskode accepts partial (prefix) codes as a comma list, kommunenummer
 * filters the business address, fraAntallAnsatte/tilAntallAnsatte bound the
 * registered headcount. Active entities only (konkurs/underAvvikling false).
 * Returns the page plus the registry's own honest total match count.
 */
export interface BrregDiscoveryQuery {
  /** NACE code prefixes, e.g. "43" or "43.22" (documented partial-code match). */
  naceCodes?: string[];
  /** 4-digit municipality numbers (business address). */
  kommunenummer?: string[];
  employeesMin?: number;
  employeesMax?: number;
  /** Page size; default 10, capped at 20. */
  limit?: number;
}

export async function discoverBrregCompanies(
  q: BrregDiscoveryQuery,
): Promise<{ companies: NormalizedCompany[]; total: number; warnings: string[] }> {
  const warnings: string[] = [];
  const limit = Math.min(Math.max(1, q.limit ?? 10), 20);

  // Documented value constraints: fraAntallAnsatte ∈ {0, 1, >4} and
  // tilAntallAnsatte ∈ {0, 4, >4} — widen in-between values instead of
  // sending a request the API would reject.
  let fra = q.employeesMin;
  if (fra !== undefined && fra > 1 && fra < 5) {
    warnings.push(`brreg accepts a minimum headcount of 0, 1 or ≥5 — widened ${fra} to 1`);
    fra = 1;
  }
  let til = q.employeesMax;
  if (til !== undefined && til > 0 && til < 4) {
    warnings.push(`brreg accepts a maximum headcount of 0, 4 or ≥5 — widened ${til} to 4`);
    til = 4;
  }

  const params: Record<string, string | number | boolean | undefined> = {
    size: limit,
    page: 0,
    konkurs: false,
    underAvvikling: false,
    naeringskode: q.naceCodes?.length ? q.naceCodes.join(",") : undefined,
    kommunenummer: q.kommunenummer?.length ? q.kommunenummer.join(",") : undefined,
    fraAntallAnsatte: fra,
    tilAntallAnsatte: til,
  };
  const url = `${BASE}/enheter?${qs(params)}`;
  const res = await get<BrregSearchResponse>(url);
  if (res.status !== 200 || !res.data) throw new Error(`brreg discovery: HTTP ${res.status}`);
  const companies = (res.data._embedded?.enheter ?? []).map((e) => normalize(e, url));
  return { companies, total: res.data.page?.totalElements ?? companies.length, warnings };
}

/**
 * Research lookup (R-08b): live name search, any legal form or status —
 * unlike the thesis-driven `search`, a "research company X" lookup must not
 * pre-filter to AS / non-bankrupt entities.
 */
export async function searchBrregByName(name: string, limit = 8): Promise<NormalizedCompany[]> {
  const url = `${BASE}/enheter?${qs({ navn: name, size: Math.min(Math.max(1, limit), 20) })}`;
  const res = await get<BrregSearchResponse>(url);
  if (res.status !== 200 || !res.data) throw new Error(`brreg name search: HTTP ${res.status}`);
  return (res.data._embedded?.enheter ?? []).map((e) => normalize(e, url));
}

/** Fetch one entity by organisasjonsnummer (the id behind "NO:<orgnr>"). */
export async function fetchBrregCompany(orgnr: string): Promise<NormalizedCompany | null> {
  const url = `${BASE}/enheter/${encodeURIComponent(orgnr)}`;
  const res = await get<BrregEnhet>(url);
  if (res.status === 404) return null;
  if (res.status !== 200 || !res.data?.organisasjonsnummer) {
    throw new Error(`brreg entity lookup: HTTP ${res.status}`);
  }
  return normalize(res.data, url);
}

export const brregConnector: Connector = {
  id: "brreg",
  name: "Brønnøysundregistrene (Norway)",
  description:
    "Norwegian central business register. Live search by industry and headcount; officers with birth dates and filed annual accounts per company.",
  searchCountries: ["NO"],
  capabilities: ["search", "officers", "financials", "employees", "contact"],
  docsUrl: "https://data.brreg.no/enhetsregisteret/api/dokumentasjon/",

  async health() {
    const res = await get<BrregSearchResponse>(`${BASE}/enheter?${qs({ size: 1 })}`, {
      ttlMs: 60_000,
    });
    return res.status === 200
      ? { ok: true, detail: "Enhetsregisteret reachable" }
      : { ok: false, detail: `HTTP ${res.status}` };
  },

  async search(query: ConnectorSearchQuery): Promise<ConnectorSearchResult> {
    const warnings: string[] = [];
    const out = new Map<string, NormalizedCompany>();
    // One paged request series per NACE code; if none given, fall back to
    // keyword name search. Pagination is documented ((page+1)*size ≤ 10 000,
    // HTTP 400 beyond; bulk downloads exist for complete datasets) — per-scan
    // caps keep us far below the window, and politeFetch throttles 1 req/s.
    const naceCodes = query.naceCodes.length > 0 ? query.naceCodes : [undefined];
    const perCode = Math.max(5, Math.ceil(query.limit / naceCodes.length));
    const PAGE_SIZE = 200;

    for (const code of naceCodes) {
      if (out.size >= query.limit) break;
      const pages = Math.ceil(Math.min(perCode, query.limit) / PAGE_SIZE);
      for (let page = 0; page < pages && out.size < query.limit; page++) {
        const params: Record<string, string | number | boolean | undefined> = {
          size: PAGE_SIZE,
          page,
          konkurs: false,
          underAvvikling: false,
          organisasjonsform: "AS",
          fraAntallAnsatte: query.employeesMin,
          tilAntallAnsatte: query.employeesMax,
        };
        if (code) {
          params.naeringskode = code;
        } else if (query.keywords[0]) {
          params.navn = query.keywords[0];
        }
        const url = `${BASE}/enheter?${qs(params)}`;
        const res = await get<BrregSearchResponse>(url);
        if (res.status !== 200 || !res.data) {
          warnings.push(`brreg search ${code ?? "keyword"} p${page}: HTTP ${res.status}`);
          break;
        }
        const batch = res.data._embedded?.enheter ?? [];
        for (const e of batch) {
          if (out.size >= query.limit) break;
          const c = normalize(e, url);
          out.set(c.registryKey, c);
        }
        if (batch.length < PAGE_SIZE) break; // result set exhausted
      }
    }
    return { companies: [...out.values()], warnings };
  },

  async enrich(company: NormalizedCompany): Promise<Partial<NormalizedCompany>> {
    const orgnr = company.registryId?.value;
    if (!orgnr) return {};
    const patch: Partial<NormalizedCompany> = {};

    const rollerUrl = `${BASE}/enheter/${orgnr}/roller`;
    const roller = await get<RollerResponse>(rollerUrl);
    if (roller.status === 200 && roller.data?.rollegrupper) {
      const list: Officer[] = [];
      for (const group of roller.data.rollegrupper) {
        for (const r of group.roller ?? []) {
          if (!r.person?.navn) continue;
          const name = [r.person.navn.fornavn, r.person.navn.mellomnavn, r.person.navn.etternavn]
            .filter(Boolean)
            .join(" ");
          list.push({
            name,
            role: r.type?.beskrivelse ?? group.type?.beskrivelse ?? "Officer",
            roleCode: r.type?.kode,
            // GDPR minimization: keep the birth year only (charter §7.3.2).
            birthYear: birthYearFrom(r.person.fodselsdato),
            active: !r.avregistrert && !r.person.erDoed,
          });
        }
      }
      if (list.length > 0) patch.officers = { list, prov: prov(rollerUrl) };
    }

    const regnskapUrl = `${REGNSKAP}/${orgnr}`;
    const regnskap = await get<RegnskapEntry[]>(regnskapUrl);
    if (regnskap.status === 200 && Array.isArray(regnskap.data)) {
      const years: FinancialYear[] = [];
      for (const entry of regnskap.data) {
        const to = entry.regnskapsperiode?.tilDato;
        const year = to ? Number(to.slice(0, 4)) : undefined;
        if (!year) continue;
        const rr = entry.resultatregnskapResultat;
        years.push({
          year,
          currency: entry.valuta ?? "NOK",
          revenue: rr?.driftsresultat?.driftsinntekter?.sumDriftsinntekter,
          ebit: rr?.driftsresultat?.driftsresultat,
          netIncome: rr?.aarsresultat,
          equity: entry.egenkapitalGjeld?.egenkapital?.sumEgenkapital,
          totalAssets: entry.eiendeler?.sumEiendeler,
          debt: entry.egenkapitalGjeld?.gjeldOversikt?.sumGjeld,
        });
      }
      if (years.length > 0) patch.financials = { years, prov: prov(regnskapUrl) };
    }

    return patch;
  },
};
