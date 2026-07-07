import type { PatentFamily } from "@/lib/types";
import { isNameSafeForEntityMatch, normalizeCompanyName } from "@/lib/entity-match";
import { politeFetch } from "./http";

/**
 * Patent enrichment scan (P1-06): look up EP patent applications for one
 * company on the EPO Linked Open Data SPARQL endpoint (data.epo.org).
 *
 * Access decision (probed 2026-07): EPO OPS requires a registered key;
 * Espacenet's public UI forbids automation; Patentstyret/DKPTO/INPI have no
 * open keyless APIs. EPO LOD is the official keyless source: public SPARQL
 * endpoint over EP publications with applicant vCards (Jena Fuseki + Lucene
 * text index). Limits we accept: EP publications only (national-only filings
 * are invisible) and no citation/legal-status data (so patent QUALITY stays
 * not-yet-collected).
 *
 * Entity matching is conservative (framework fact-ownership, no false
 * positives): Lucene phrase search on the ASCII-folded name, then client-side
 * EXACT equality of normalized applicant name + country. Unmatched beats
 * fuzzy-matched; generic names are refused entirely (see entity-match.ts).
 *
 * Politeness: 1 request per company per scan, politeFetch host allowlist +
 * default 1 req/s throttle, 24h cache, 2 MB body cap.
 */

const SPARQL_ENDPOINT = "https://data.epo.org/linked-data/query";
/** Charter §5.2: every fetch from this module is pinned to this host. */
const HOSTS = ["data.epo.org"];
const SPARQL_TTL_MS = 24 * 3600 * 1000;
const SPARQL_TIMEOUT_MS = 25_000;
const BODY_CAP_BYTES = 2 * 1024 * 1024;
/** Applications per company, defensive cap. */
const MAX_APPLICATIONS = 100;

export interface PatentScanResult {
  /** True when the lookup ran to completion (0 matches is still ok=true). */
  ok: boolean;
  /** Conservative exact matches only. */
  patents: PatentFamily[];
  /** Candidate applicant rows seen before client-side validation. */
  candidatesSeen: number;
  ref: string;
  fetchedAt: string;
  error?: string;
}

export const PATENT_MATCH_METHOD = "exact-normalized-name+country";

/** One row of the grouped SPARQL response (internal shape). */
export interface ApplicantRow {
  applicationNumber: string;
  applicantName: string;
  applicantCountry?: string;
  filingDate?: string;
  publicationNumber?: string;
  /** publicationKind URIs or suffixes, comma-joined ("...publicationKind_A1,...publicationKind_B1"). */
  kinds?: string;
  title?: string;
  /** IPC class URIs, comma-joined. */
  ipcs?: string;
}

interface SparqlBinding {
  [variable: string]: { type: string; value: string } | undefined;
}

/**
 * Grouped query: one row per (applicant vCard, application) so name and
 * country always come from the SAME vCard — sampling across joint applicants
 * could otherwise mix fields and distort the match check.
 */
export function buildSparqlQuery(foldedPhrase: string): string {
  // Lucene phrase query; quotes inside the phrase are stripped by the caller.
  return `PREFIX text: <http://jena.apache.org/text#>
PREFIX vcard: <http://www.w3.org/2006/vcard/ns#>
PREFIX patent: <http://data.epo.org/linked-data/def/patent/>
SELECT ?appNum ?fn
       (SAMPLE(?cc) AS ?country)
       (MIN(?filingDate) AS ?filed)
       (SAMPLE(?pubNum) AS ?pubn)
       (GROUP_CONCAT(DISTINCT ?kind ; SEPARATOR=",") AS ?kinds)
       (SAMPLE(?titleEn) AS ?title)
       (GROUP_CONCAT(DISTINCT ?ipc ; SEPARATOR=",") AS ?ipcs)
WHERE {
  ?vc text:query (vcard:fn "\\"${foldedPhrase}\\"") .
  ?vc vcard:fn ?fn .
  OPTIONAL { ?vc vcard:hasAddress/patent:countryCode ?cc }
  ?pub patent:applicantVC ?vc .
  ?pub patent:application ?app .
  ?app patent:applicationNumber ?appNum .
  ?pub patent:publicationKind ?kind .
  OPTIONAL { ?app patent:filingDate ?filingDate }
  OPTIONAL { ?pub patent:publicationNumber ?pubNum }
  OPTIONAL { ?pub patent:titleOfInvention ?titleEn . FILTER(langMatches(lang(?titleEn), "en")) }
  OPTIONAL { ?pub patent:classificationIPCInventive ?ipc }
}
GROUP BY ?vc ?fn ?appNum
LIMIT ${MAX_APPLICATIONS}`;
}

/** Parse the SPARQL JSON results into applicant rows (exported for tests). */
export function parseSparqlRows(json: unknown): ApplicantRow[] {
  const bindings =
    (json as { results?: { bindings?: SparqlBinding[] } } | null)?.results?.bindings ?? [];
  const rows: ApplicantRow[] = [];
  for (const b of bindings) {
    const appNum = b.appNum?.value;
    const fn = b.fn?.value;
    if (!appNum || !fn) continue;
    rows.push({
      applicationNumber: appNum,
      applicantName: fn,
      applicantCountry: b.country?.value,
      filingDate: b.filed?.value,
      publicationNumber: b.pubn?.value,
      kinds: b.kinds?.value,
      title: b.title?.value,
      ipcs: b.ipcs?.value,
    });
  }
  return rows;
}

/** "…publicationKind_B1" → granted; any B kind means an EP grant was published. */
export function grantedFromKinds(kinds: string | undefined): boolean {
  if (!kinds) return false;
  return kinds
    .split(",")
    .map((k) => k.slice(k.lastIndexOf("_") + 1))
    .some((k) => k.startsWith("B"));
}

/** Shortest IPC token = the class-level code (e.g. "E05D" beside "E05D13-00"). */
export function primaryIpcClass(ipcs: string | undefined): string | undefined {
  if (!ipcs) return undefined;
  const codes = ipcs
    .split(",")
    .map((u) => u.slice(u.lastIndexOf("/") + 1))
    .filter(Boolean)
    .sort((a, b) => a.length - b.length);
  return codes[0];
}

/**
 * Client-side conservative validation: keep only rows whose normalized
 * applicant name EXACTLY equals the company's normalized name and whose
 * country matches (a row without a country is dropped — prefer unmatched).
 * Dedupes by application number.
 */
export function matchApplicantRows(
  rows: ApplicantRow[],
  companyName: string,
  country: string,
): PatentFamily[] {
  const wanted = normalizeCompanyName(companyName);
  if (!isNameSafeForEntityMatch(wanted)) return [];
  const byApplication = new Map<string, PatentFamily>();
  for (const row of rows) {
    if (normalizeCompanyName(row.applicantName) !== wanted) continue;
    if (!row.applicantCountry || row.applicantCountry.toUpperCase() !== country.toUpperCase()) continue;
    const existing = byApplication.get(row.applicationNumber);
    const family: PatentFamily = {
      applicationNumber: row.applicationNumber,
      publicationNumber: row.publicationNumber ? `EP ${row.publicationNumber}` : undefined,
      filingDate: row.filingDate,
      granted: grantedFromKinds(row.kinds) || (existing?.granted ?? false),
      title: row.title ?? existing?.title,
      ipcClass: primaryIpcClass(row.ipcs) ?? existing?.ipcClass,
      applicantName: row.applicantName,
      applicantCountry: row.applicantCountry.toUpperCase(),
      matchMethod: PATENT_MATCH_METHOD,
    };
    byApplication.set(row.applicationNumber, family);
  }
  return [...byApplication.values()].sort((a, b) =>
    (b.filingDate ?? "").localeCompare(a.filingDate ?? ""),
  );
}

/**
 * Look up EP patent applications for a company. Never throws; a failed or
 * refused lookup returns ok=false so callers do NOT record an observed
 * absence for it.
 */
export async function scanPatents(companyName: string, country: string): Promise<PatentScanResult> {
  const fetchedAt = new Date().toISOString();
  const normalized = normalizeCompanyName(companyName);
  if (!isNameSafeForEntityMatch(normalized)) {
    return {
      ok: false,
      patents: [],
      candidatesSeen: 0,
      ref: SPARQL_ENDPOINT,
      fetchedAt,
      error: "name too generic for conservative matching",
    };
  }

  const phrase = normalized.replace(/"/g, "");
  const query = buildSparqlQuery(phrase);
  // GET (SPARQL protocol) so politeFetch's TTL cache absorbs re-scans.
  const ref = `${SPARQL_ENDPOINT}?query=${encodeURIComponent(query)}`;
  try {
    const res = await politeFetch(ref, {
      headers: { Accept: "application/sparql-results+json" },
      allowedHosts: HOSTS,
      timeoutMs: SPARQL_TIMEOUT_MS,
      ttlMs: SPARQL_TTL_MS,
      maxBodyBytes: BODY_CAP_BYTES,
    });
    if (res.status !== 200) {
      return { ok: false, patents: [], candidatesSeen: 0, ref, fetchedAt, error: `HTTP ${res.status}` };
    }
    let json: unknown;
    try {
      json = JSON.parse(res.body);
    } catch {
      return { ok: false, patents: [], candidatesSeen: 0, ref, fetchedAt, error: "non-JSON response" };
    }
    const rows = parseSparqlRows(json);
    const patents = matchApplicantRows(rows, companyName, country);
    return { ok: true, patents, candidatesSeen: rows.length, ref, fetchedAt };
  } catch (err) {
    return {
      ok: false,
      patents: [],
      candidatesSeen: 0,
      ref,
      fetchedAt,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
