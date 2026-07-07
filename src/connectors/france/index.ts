import type {
  FinancialYear,
  NormalizedCompany,
  Officer,
  Provenance,
} from "@/lib/types";
import type { Connector, ConnectorSearchQuery, ConnectorSearchResult } from "../types";
import { politeJson, qs } from "../http";
import { FR_NAF_CODES } from "./naf-codes";

/**
 * France — two official no-key sources:
 *  - recherche-entreprises.api.gouv.fr: company search incl. directors with
 *    birth dates (the succession goldmine).
 *  - data.economie.gouv.fr "ratios_inpi_bce": filed INPI accounts with
 *    revenue, EBITDA (EBE), EBIT and net income by SIREN.
 */

const SEARCH_BASE = "https://recherche-entreprises.api.gouv.fr/search";
const RATIOS_BASE =
  "https://data.economie.gouv.fr/api/explore/v2.1/catalog/datasets/ratios_inpi_bce/records";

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
      birthDate: d.date_de_naissance ?? d.annee_de_naissance ?? undefined,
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
}

export const franceConnector: Connector = {
  id: "recherche-entreprises",
  name: "Recherche d'entreprises (France)",
  description:
    "Official French company search. Directors with birth dates in search results; filed INPI accounts (revenue, EBE, EBIT, net income) joined per SIREN.",
  searchCountries: ["FR"],
  capabilities: ["search", "officers", "financials", "employees"],
  docsUrl: "https://recherche-entreprises.api.gouv.fr/docs/",

  async health() {
    const res = await politeJson<FrSearchResponse>(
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
    // Unknown headcount ("NN") would be excluded by the tranche filter; that
    // is intentional: for screening we prefer companies with known size.
    const baseParams: Record<string, string | number | boolean | undefined> = {
      etat_administratif: "A",
      per_page: Math.min(query.limit, 25),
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

    for (const params of requests) {
      if (out.size >= query.limit) break;
      const url = `${SEARCH_BASE}?${qs(params)}`;
      const res = await politeJson<FrSearchResponse>(url);
      if (res.status !== 200 || !res.data) {
        warnings.push(`recherche-entreprises: HTTP ${res.status}`);
        continue;
      }
      for (const r of res.data.results ?? []) {
        if (out.size >= query.limit) break;
        const c = normalize(r, url);
        out.set(c.registryKey, c);
      }
    }
    return { companies: [...out.values()], warnings };
  },

  async enrich(company: NormalizedCompany): Promise<Partial<NormalizedCompany>> {
    const siren = company.registryId?.value;
    if (!siren) return {};
    const where = encodeURIComponent(`siren="${siren}"`);
    const order = encodeURIComponent("date_cloture_exercice desc");
    const url = `${RATIOS_BASE}?where=${where}&order_by=${order}&limit=4`;
    const res = await politeJson<{ results?: RatioRecord[] }>(url);
    if (res.status !== 200 || !res.data?.results?.length) return {};

    const byYear = new Map<number, FinancialYear>();
    for (const r of res.data.results) {
      const year = r.date_cloture_exercice ? Number(r.date_cloture_exercice.slice(0, 4)) : NaN;
      if (!Number.isFinite(year) || byYear.has(year)) continue;
      byYear.set(year, {
        year,
        currency: "EUR",
        revenue: r.chiffre_d_affaires,
        ebitda: r.ebe,
        ebit: r.ebit,
        netIncome: r.resultat_net,
      });
    }
    if (byYear.size === 0) return {};
    return {
      financials: {
        years: [...byYear.values()].sort((a, b) => b.year - a.year),
        prov: { source: "recherche-entreprises", ref: url, fetchedAt: new Date().toISOString() },
      },
    };
  },
};
