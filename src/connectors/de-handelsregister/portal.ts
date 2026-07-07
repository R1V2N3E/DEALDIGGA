import { politeFetch } from "../http";
import { takeBudget, withPortalLock, PortalBlockedError } from "./budget";
import {
  looksBlocked,
  parseResultsPage,
  parseSearchPage,
  type ParsedResultsPage,
  type PortalHit,
} from "./parse";
import type { RegisterType } from "./codes";

/**
 * JSF/PrimeFaces flow against the common register portal
 * (www.handelsregister.de) — plain HTTP, no browser:
 *
 *   1. GET /rp_web/welcome.xhtml                 -> JSESSIONID cookie
 *   2. GET /rp_web/erweitertesuche/welcome.xhtml -> search form + ViewState
 *   3. POST the search form ("form")             -> 302 to the results page
 *   4. GET the results page                      -> hit list + new ViewState
 *   5. POST ergebnissForm with an SI link id     -> XJustiz XML download
 *
 * Every request consumes one unit of the rolling-hour budget (budget.ts) and
 * is throttled to ≥72s by the politeFetch per-host interval. A whole lookup
 * (search + SI downloads) holds the portal mutex — the JSF conversation is
 * stateful and interleaved flows would corrupt each other's ViewState.
 * Block/captcha pages raise PortalBlockedError, never worked around (memo §4).
 *
 * ToS context (docs/german-registry-access.md): Nutzungsordnung cap of 60
 * searches/entity retrievals per hour; free retrieval per §9(1) HGB since
 * 2022-08-01; whitelist-IP application available at the Servicestelle
 * Registerportal (AG Hagen) if higher volume is ever justified.
 */

const BASE = "https://www.handelsregister.de";
/** Charter §5.2: every fetch from this connector is pinned to this host. */
const HOSTS = ["www.handelsregister.de"];
/** SI generation can be slow on the portal side (observed >30s live). */
const TIMEOUT_MS = 60_000;
/** Reuse the JSF session across lookups in a batch; a fresh one costs 1 unit. */
const SESSION_TTL_MS = 10 * 60 * 1000;

export class PortalFlowError extends Error {
  readonly code = "portal_flow";
  constructor(step: string, detail: string) {
    super(`de-handelsregister: ${step} failed — ${detail}`);
    this.name = "PortalFlowError";
  }
}

interface PortalSession {
  cookies: Map<string, string>;
  createdAt: number;
}

/** Survives dev hot reloads, same pattern as the http.ts caches. */
const globalState = globalThis as unknown as { __dsHrSession?: PortalSession | null };

function cookieHeader(session: PortalSession): string {
  return [...session.cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

function absorbCookies(session: PortalSession, headers: Headers | undefined): void {
  if (!headers) return;
  for (const line of headers.getSetCookie()) {
    const [pair] = line.split(";");
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    if (value === '""' || value === "") session.cookies.delete(name);
    else session.cookies.set(name, value);
  }
}

async function portalGet(session: PortalSession, pathAndQuery: string) {
  takeBudget(1);
  const res = await politeFetch(`${BASE}${pathAndQuery}`, {
    allowedHosts: HOSTS,
    ttlMs: 0, // JSF pages are session-specific — never serve them from cache
    timeoutMs: TIMEOUT_MS,
    headers: {
      Accept: "text/html,application/xhtml+xml",
      ...(session.cookies.size > 0 ? { Cookie: cookieHeader(session) } : {}),
    },
  });
  absorbCookies(session, res.headers);
  return res;
}

async function portalPost(session: PortalSession, pathAndQuery: string, form: Record<string, string>) {
  takeBudget(1);
  const res = await politeFetch(`${BASE}${pathAndQuery}`, {
    method: "POST",
    allowedHosts: HOSTS,
    timeoutMs: TIMEOUT_MS,
    headers: {
      Accept: "text/html,application/xhtml+xml,application/xml",
      "Content-Type": "application/x-www-form-urlencoded",
      Cookie: cookieHeader(session),
    },
    body: new URLSearchParams(form).toString(),
  });
  absorbCookies(session, res.headers);
  return res;
}

function assertNotBlocked(html: string, step: string): void {
  const blocked = looksBlocked(html);
  if (blocked) throw new PortalBlockedError(`${blocked} at ${step}`);
}

/** GET the advanced-search page on a cached-or-fresh session (1–2 units). */
async function openSearchPage(): Promise<{
  session: PortalSession;
  viewState: string;
  formAction: string;
}> {
  let session = globalState.__dsHrSession ?? null;
  if (!session || Date.now() - session.createdAt > SESSION_TTL_MS) {
    session = { cookies: new Map(), createdAt: Date.now() };
    const home = await portalGet(session, "/rp_web/welcome.xhtml");
    if (home.status !== 200) throw new PortalFlowError("session open", `HTTP ${home.status}`);
    assertNotBlocked(home.body, "session open");
    globalState.__dsHrSession = session;
  }
  const adv = await portalGet(session, "/rp_web/erweitertesuche/welcome.xhtml");
  if (adv.status !== 200) {
    globalState.__dsHrSession = null;
    throw new PortalFlowError("advanced search page", `HTTP ${adv.status}`);
  }
  assertNotBlocked(adv.body, "advanced search page");
  const parsed = parseSearchPage(adv.body);
  if (!parsed) {
    globalState.__dsHrSession = null;
    throw new PortalFlowError("advanced search page", "no form/ViewState found");
  }
  return { session, ...parsed };
}

export interface PortalSearchCriteria {
  /** Keyword(s) for form:schlagwoerter. */
  keywords?: string;
  /** 1 = all words, 2 = at least one, 3 = exact company name. */
  keywordOption?: 1 | 2 | 3;
  city?: string;
  registerType?: RegisterType;
  registerNumber?: string;
  /** XJustiz court code (form:registergericht_input). */
  courtCode?: string;
  includeDeleted?: boolean;
  resultsPerPage?: 10 | 25 | 50 | 100;
}

function buildSearchForm(viewState: string, c: PortalSearchCriteria): Record<string, string> {
  const form: Record<string, string> = {
    form: "form",
    "form:schlagwoerter": c.keywords ?? "",
    "form:schlagwortOptionen": String(c.keywordOption ?? 1),
    "form:NiederlassungSitz": c.city ?? "",
    "form:registerArt_input": c.registerType ?? "",
    "form:registerNummer": c.registerNumber ?? "",
    "form:registergericht_input": c.courtCode ?? "",
    "form:rechtsform_input": "",
    "form:postleitzahl": "",
    "form:ort": "",
    "form:strasse": "",
    "form:ergebnisseProSeite_input": String(c.resultsPerPage ?? 10),
    "form:btnSuche": "",
    "javax.faces.ViewState": viewState,
    suchTyp: "e",
  };
  if (c.includeDeleted) form["form:auchGeloeschte_input"] = "on";
  return form;
}

async function doSearch(criteria: PortalSearchCriteria): Promise<{
  session: PortalSession;
  results: ParsedResultsPage;
}> {
  const { session, viewState, formAction } = await openSearchPage();

  const post = await portalPost(session, formAction, buildSearchForm(viewState, criteria));
  let resultsHtml: string;
  if (post.status >= 300 && post.status < 400) {
    const location = post.headers?.get("location");
    if (!location) throw new PortalFlowError("search", "redirect without location");
    const target = new URL(location, BASE);
    const follow = await portalGet(session, target.pathname + target.search);
    if (follow.status !== 200) throw new PortalFlowError("results page", `HTTP ${follow.status}`);
    resultsHtml = follow.body;
  } else if (post.status === 200) {
    resultsHtml = post.body; // some JSF paths render the results in place
  } else {
    throw new PortalFlowError("search", `HTTP ${post.status}`);
  }
  assertNotBlocked(resultsHtml, "results page");

  const results = parseResultsPage(resultsHtml);
  if (!results) {
    globalState.__dsHrSession = null;
    throw new PortalFlowError("results page", "no ergebnissForm/ViewState found");
  }
  return { session, results };
}

async function doFetchSi(
  session: PortalSession,
  results: ParsedResultsPage,
  hit: PortalHit,
): Promise<string> {
  if (!hit.siLinkId) {
    throw new PortalFlowError(
      "SI download",
      `no SI link offered for ${hit.registerType} ${hit.registerNumber}`,
    );
  }
  let res: Awaited<ReturnType<typeof portalPost>>;
  try {
    res = await portalPost(session, results.formAction, {
      ergebnissForm: "ergebnissForm",
      [hit.siLinkId]: hit.siLinkId,
      "javax.faces.ViewState": results.viewState,
    });
  } catch (err) {
    // A timeout/abort mid-POST leaves the JSF conversation in an unknown
    // state (observed live: the next POST on the session 302s away).
    globalState.__dsHrSession = null;
    throw err;
  }
  if (res.status >= 300 && res.status < 400) {
    // POST-redirect-GET document serving; follow once (costs 1 budget unit).
    const location = res.headers?.get("location");
    if (!location) throw new PortalFlowError("SI download", `HTTP ${res.status} without location`);
    const target = new URL(location, BASE);
    res = await portalGet(session, target.pathname + target.search);
  }
  if (res.status !== 200) {
    globalState.__dsHrSession = null;
    throw new PortalFlowError("SI download", `HTTP ${res.status}`);
  }
  const body = res.body.trimStart();
  if (!body.startsWith("<?xml") && !body.includes("nachricht.reg")) {
    // An HTML page here means the conversation expired or the portal balked.
    globalState.__dsHrSession = null;
    assertNotBlocked(res.body, "SI download");
    throw new PortalFlowError("SI download", "response is not XJustiz XML (session expired?)");
  }
  return res.body;
}

export interface PortalLookupResult {
  hits: PortalHit[];
  /**
   * SI XML per downloaded hit, keyed by index into `hits`. Failed downloads
   * carry the error message in `warnings` instead — never fabricated.
   */
  siByHit: Map<number, string>;
  warnings: string[];
  fetchedAt: string;
}

/**
 * One atomic portal lookup: search, then download SI for the hits selected
 * by `chooseSi` (bounded by the caller). Holds the portal mutex end-to-end
 * so parallel callers cannot corrupt the JSF conversation. Budget: 2–3 units
 * for the search (+1 on a cold session) plus 1 per SI download.
 */
export function portalLookup(
  criteria: PortalSearchCriteria,
  chooseSi: (hits: PortalHit[]) => number[] = () => [],
): Promise<PortalLookupResult> {
  return withPortalLock(async () => {
    const { session, results } = await doSearch(criteria);
    const fetchedAt = new Date().toISOString();
    const siByHit = new Map<number, string>();
    const warnings: string[] = [];
    for (const idx of chooseSi(results.hits)) {
      const hit = results.hits[idx];
      if (!hit) continue;
      try {
        siByHit.set(idx, await doFetchSi(session, results, hit));
      } catch (err) {
        if (err instanceof PortalBlockedError) throw err; // stop the whole lookup
        warnings.push(err instanceof Error ? err.message : String(err));
      }
    }
    return { hits: results.hits, siByHit, warnings, fetchedAt };
  });
}

/** Test-only: drop the cached session. */
export function resetSessionForTests(): void {
  globalState.__dsHrSession = null;
}
