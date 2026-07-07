import type { NormalizedCompany } from "@/lib/types";
import type { Connector, ConnectorSearchQuery, ConnectorSearchResult } from "../types";
import { budgetRemaining, MAX_REQUESTS_PER_WINDOW, PortalBudgetError } from "./budget";
import { hitToNormalized, siToNormalized } from "./normalize";
import { parseSiXml, type PortalHit } from "./parse";
import { portalLookup } from "./portal";
import { COURTS, isRegisterType, type RegisterType } from "./codes";

/**
 * de-handelsregister — German commercial register via the official common
 * register portal (www.handelsregister.de), P3-02b.
 *
 * Research header (add-data-connector skill, step 1):
 *  - Access path: the portal's JSF search + free structured register content
 *    (SI, XJustiz XML). No API, no key. Retrieval free since 2022-08-01
 *    (DiRUG); information purpose per §9(1) HGB.
 *  - ToS: Registerportal Nutzungsordnung caps usage at 60 searches / entity
 *    retrievals per hour; the portal FAQ warns mass queries can be criminal
 *    (§§303a/303b StGB). Full review: docs/german-registry-access.md (the
 *    decision memo — binding for this connector).
 *  - Politeness: 72s per-host interval (http.ts) + rolling-hour budget of 40
 *    (budget.ts) + full-flow serialization; stop-and-flag on block pages.
 *  - Whitelist-IP application at the Servicestelle Registerportal (AG Hagen)
 *    is the documented path if more volume is ever needed (user action).
 *  - Delivers: identity, legal form, court + HRA/HRB (the registry key),
 *    status, address, business purpose, founding (Satzung date where
 *    recorded), officers with roles + birth YEARS (charter §7.3.2).
 *  - Does NOT deliver: financials, headcount, industry codes — the
 *    estimation ladder and honest-absence UI handle those (memo §3).
 */

/**
 * Registry key format: DE:<courtCode>:<TYPE><number>, e.g. DE:R3306:HRB45250.
 * Court codes may carry a branch suffix letter observed in SI sender fields
 * ("Y1206V" for Jena) — accepted, and normalized to the canonical dropdown
 * code when known so enrich searches use a value the portal form accepts.
 */
const DE_KEY_RE = /^DE:([A-Z]\d{4}[A-Z]?):(HRA|HRB|GnR|PR|VR|GsR)([0-9]+[A-ZÄÖÜ]{0,3})$/;

export function parseDeKey(
  key: string,
): { courtCode: string; registerType: RegisterType; registerNumber: string } | null {
  const m = key.match(DE_KEY_RE);
  if (!m || !isRegisterType(m[2])) return null;
  let courtCode = m[1];
  if (!COURTS[courtCode] && COURTS[courtCode.slice(0, 5)]) courtCode = courtCode.slice(0, 5);
  return { courtCode, registerType: m[2], registerNumber: m[3] };
}

/** SI re-fetch policy (memo): only when our copy is ≥30 days old. */
const SI_MAX_AGE_MS = 30 * 24 * 3600 * 1000;
/** Leave headroom for backfill/queue work before starting a keyword search. */
const SEARCH_MIN_BUDGET = 8;
/** SI downloads per keyword search — discovery stays inside one scan's share. */
const SEARCH_SI_CAP = 0;

export const deHandelsregisterConnector: Connector = {
  id: "de-handelsregister",
  name: "Handelsregister (Registerportal, DE)",
  description:
    "German commercial register via the official common register portal. Free structured register content (XJustiz SI): identity, court + HRA/HRB, status, officers with birth years. Hard ToS cap: 60 requests/hour — searches are budgeted and serialized. No financials by design.",
  searchCountries: ["DE"],
  capabilities: ["search", "identity", "officers", "status"],
  docsUrl: "https://www.handelsregister.de",

  /**
   * No live ping: a health request would spend 1/40 of the hourly budget.
   * Reports the budget window instead — "ok" means we are allowed to work.
   */
  async health() {
    const remaining = budgetRemaining();
    return remaining > 0
      ? {
          ok: true,
          detail: `budget ${remaining}/${MAX_REQUESTS_PER_WINDOW} requests left this hour (ToS cap 60/h, no live ping)`,
        }
      : { ok: false, detail: "hourly request budget exhausted — resumes automatically" };
  },

  /**
   * Keyword discovery. Deliberately narrow: ONE portal search per scan (the
   * first thesis keyword), hit-list stubs only — officer/status depth comes
   * from enrich() so the 60/h budget is spent where scoring needs it.
   */
  async search(query: ConnectorSearchQuery): Promise<ConnectorSearchResult> {
    if (!query.countries.includes("DE")) return { companies: [], warnings: [] };
    const keyword = query.keywords.find((k) => k.trim().length >= 3);
    if (!keyword) {
      return {
        companies: [],
        warnings: ["de-handelsregister: no usable thesis keyword — skipping (unscoped register search is not polite)"],
      };
    }
    if (budgetRemaining() < SEARCH_MIN_BUDGET) {
      return {
        companies: [],
        warnings: ["de-handelsregister: hourly budget too low for a search — will catch up next scan"],
      };
    }

    try {
      const lookup = await portalLookup(
        { keywords: keyword.trim(), keywordOption: 1, resultsPerPage: 25 },
        () => Array.from({ length: SEARCH_SI_CAP }, (_, i) => i),
      );
      const companies: NormalizedCompany[] = [];
      const warnings = [...lookup.warnings];
      for (const hit of lookup.hits.slice(0, query.limit)) {
        const nc = hitToNormalized(hit, lookup.fetchedAt);
        if (nc) companies.push(nc);
        else warnings.push(`de-handelsregister: hit "${hit.name}" (Amtsgericht ${hit.court}) has no known court code — skipped`);
      }
      if (query.keywords.length > 1) {
        warnings.push(
          `de-handelsregister: searched first keyword only ("${keyword.trim()}") — 60/h ToS cap`,
        );
      }
      return { companies, warnings };
    } catch (err) {
      return {
        companies: [],
        warnings: [`de-handelsregister: ${err instanceof Error ? err.message : String(err)}`],
      };
    }
  },

  /**
   * Register depth for one DE:… company: search its court + register number,
   * download the SI extract (≈4 budget units) and return the parsed record.
   * Skips (returns {}) while our SI copy is <30 days old.
   */
  async enrich(company: NormalizedCompany): Promise<Partial<NormalizedCompany>> {
    const reg = parseDeKey(company.registryKey);
    if (!reg) return {};

    const officersProv = company.officers?.prov;
    if (officersProv?.source === "de-handelsregister") {
      const age = Date.now() - new Date(officersProv.fetchedAt).getTime();
      if (Number.isFinite(age) && age < SI_MAX_AGE_MS) return {}; // fresh enough (memo cache rule)
    }

    const matchesKey = (h: PortalHit) =>
      h.courtCode === reg.courtCode &&
      h.registerType === reg.registerType &&
      h.registerNumber === reg.registerNumber;

    try {
      const lookup = await portalLookup(
        {
          registerType: reg.registerType,
          registerNumber: reg.registerNumber.replace(/[A-ZÄÖÜ]+$/, ""),
          courtCode: reg.courtCode,
          resultsPerPage: 25,
        },
        (hits) => {
          const idx = hits.findIndex((h) => matchesKey(h) && h.siLinkId);
          return idx >= 0 ? [idx] : [];
        },
      );
      const entry = [...lookup.siByHit.entries()][0];
      if (!entry) return {};
      const [idx, xml] = entry;
      const si = parseSiXml(xml);
      const nc = si ? siToNormalized(si, { hit: lookup.hits[idx], fetchedAt: lookup.fetchedAt }) : null;
      if (!nc || nc.registryKey !== company.registryKey) return {}; // identity mismatch — refuse
      // Return everything except the key (the caller persists the merge).
      const { registryKey: _unused, country: _c, ...patch } = nc;
      void _unused;
      void _c;
      return patch;
    } catch (err) {
      if (err instanceof PortalBudgetError) return {}; // honest skip; queue retries next hour
      throw err;
    }
  },
};

export { backfillGermanStubs, chooseBackfillMatch, findGermanGleifStubs } from "./backfill";
export type { BackfillReport } from "./backfill";
export { budgetRemaining, budgetUsed, resetBudgetForTests, MAX_REQUESTS_PER_WINDOW, PortalBudgetError, PortalBlockedError } from "./budget";
export { parseSiXml, parseResultsPage, parseRegisterId } from "./parse";
export { siToNormalized, hitToNormalized, registryKeyFor } from "./normalize";
