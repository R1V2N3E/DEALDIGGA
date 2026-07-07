import { eq } from "drizzle-orm";
import type { DB } from "@/db";
import { nowIso, schema } from "@/db";
import type { FinancialYear, NormalizedCompany, Provenance } from "@/lib/types";
import { isNameSafeForEntityMatch, normalizeCompanyName } from "@/lib/entity-match";
import { politeJson } from "./http";
import { persistCompany } from "./persist";
import { parseDeKey } from "./de-handelsregister";
import { COURTS } from "./de-handelsregister/codes";

/**
 * openregister — German financials enrichment via the OpenRegister API
 * (P3-02c, docs/german-registry-access.md §5 Option A, user-approved).
 *
 * Research header (add-data-connector skill, step 1):
 *  - Access path: commercial REST API (api.openregister.de), Bearer key from
 *    OPENREGISTER_API_KEY (server-side env only — never the DB, never the
 *    client). Data: structured financial statements + pre-computed
 *    indicators derived from official Bundesanzeiger/Unternehmensregister
 *    filings (docs.openregister.de/sources/bundesanzeiger).
 *  - Pricing/politeness: credit-based (autocomplete 1 credit, financials 10
 *    credits — docs.openregister.de/pricing). The docs publish no hard
 *    request-rate cap (429 signals throttling); we keep the politeFetch
 *    default of 1 req/s, cache responses 24h, cap lookups per queue batch,
 *    and back off conclusively on 402 (out of credits) / 429.
 *  - This is NOT a registry: aggregator provenance (memo §5 — DC base 0.75
 *    in confidence.ts). The aq.fin factors themselves score filed accounts
 *    at ACCOUNTS_BASE, exactly like other filed-accounts sources. The
 *    issuing-registry merge rule in persist.ts keeps identity fields owned
 *    by de-handelsregister; this step only contributes financials rows.
 *  - Scope: financials ONLY, for companies already resolved to a German
 *    register entry (registryKey "DE:…"). Estimation ladder remains the
 *    fallback wherever OpenRegister has nothing filed.
 */

const API_HOST = "api.openregister.de";
const API_BASE = `https://${API_HOST}`;
/** Re-consult OpenRegister for a company at most every 30 days. */
const LOOKUP_TTL_MS = 30 * 24 * 3600 * 1000;
/** provJson bookkeeping key recording the last conclusive lookup. */
const LOOKUP_PROV_KEY = "financialsLookup";

export function openRegisterEnabled(): boolean {
  return Boolean(process.env.OPENREGISTER_API_KEY);
}

function authHeaders(): Record<string, string> {
  return { Authorization: `Bearer ${process.env.OPENREGISTER_API_KEY}` };
}

// ---------------------------------------------------------------- API shapes

interface OrSearchHit {
  company_id: string;
  name: string;
  register_number: string;
  register_type: string;
  register_court: string;
  active: boolean;
}

interface OrIndicator {
  date: string;
  report_id: string;
  balance_sheet_total: number | null;
  net_income: number | null;
  ebit: number | null;
  ebitda: number | null;
  revenue: number | null;
  equity: number | null;
  financial_debt: number | null;
  bank_debt: number | null;
}

interface OrFinancialsResponse {
  reports: { report_id: string; consolidated: boolean; report_end_date: string }[];
  indicators: OrIndicator[];
}

export type OpenRegisterResult =
  | { ok: true; years: FinancialYear[]; prov: Provenance; companyId: string }
  | {
      ok: false;
      /** True = "we looked, nothing attributable/filed" — record and back off. */
      conclusive: boolean;
      reason: string;
    };

// ---------------------------------------------------------------- matching

/** Loose court agreement: our XJustiz court name appears in theirs or vice versa. */
function courtAgrees(ourCourtName: string | undefined, theirs: string): boolean {
  if (!ourCourtName) return true; // unknown code — number+type+name carry the match
  const a = ourCourtName.trim().toLowerCase();
  const b = theirs.trim().toLowerCase();
  return a.length > 0 && (b.includes(a) || a.includes(b));
}

/**
 * Pure matcher (exported for tests): pick the one autocomplete hit that is
 * provably our register entry, or refuse. Register numbers are court-scoped,
 * so number+type alone never suffices — exact normalized-name equality is
 * mandatory, court agreement guards the remainder.
 */
export function chooseOpenRegisterMatch(
  company: { registryKey: string; name: string },
  hits: OrSearchHit[],
): { companyId: string } | { refused: string } {
  const reg = parseDeKey(company.registryKey);
  if (!reg) return { refused: `not a German register key (${company.registryKey})` };
  const wanted = normalizeCompanyName(company.name);
  if (!isNameSafeForEntityMatch(wanted)) {
    return { refused: `name too generic for safe matching ("${company.name}")` };
  }
  const ourNumber = reg.registerNumber.replace(/[A-ZÄÖÜ]+$/, "");
  const ourCourtName = COURTS[reg.courtCode];

  const matches = hits.filter(
    (h) =>
      h.register_type === reg.registerType &&
      h.register_number.replace(/[A-ZÄÖÜ]+$/, "").trim() === ourNumber &&
      normalizeCompanyName(h.name) === wanted &&
      courtAgrees(ourCourtName, h.register_court),
  );
  if (matches.length === 0) return { refused: "no hit agrees on register number, type and name" };
  if (matches.length > 1) {
    // Same number+type+name at multiple courts and our court is ambiguous.
    const uniqueIds = new Set(matches.map((m) => m.company_id));
    if (uniqueIds.size > 1) return { refused: `ambiguous: ${uniqueIds.size} distinct register entries match` };
  }
  return { companyId: matches[0].company_id };
}

// ---------------------------------------------------------------- indicators

/** Cents → whole EUR; null → undefined (absent, never zero-filled). */
function eur(cents: number | null | undefined): number | undefined {
  return cents === null || cents === undefined ? undefined : cents / 100;
}

/**
 * Map indicator rows to FinancialYear entries. Consolidated group reports
 * are skipped (SME target = the entity, not its group); the fiscal year is
 * the report's end-date year, falling back to the indicator date.
 */
export function indicatorsToYears(data: OrFinancialsResponse): FinancialYear[] {
  const reportById = new Map(data.reports.map((r) => [r.report_id, r]));
  const byYear = new Map<number, FinancialYear>();
  for (const ind of data.indicators) {
    const report = reportById.get(ind.report_id);
    if (report?.consolidated) continue;
    const dateStr = report?.report_end_date || ind.date;
    const year = Number(String(dateStr).slice(0, 4));
    if (!Number.isFinite(year) || year < 1900) continue;
    const fy: FinancialYear = {
      year,
      currency: "EUR", // Bundesanzeiger filings are EUR-denominated
      revenue: eur(ind.revenue),
      ebitda: eur(ind.ebitda),
      ebit: eur(ind.ebit),
      netIncome: eur(ind.net_income),
      equity: eur(ind.equity),
      totalAssets: eur(ind.balance_sheet_total),
      debt: eur(ind.financial_debt) ?? eur(ind.bank_debt),
    };
    const hasData = [fy.revenue, fy.ebitda, fy.ebit, fy.netIncome, fy.equity, fy.totalAssets, fy.debt].some(
      (v) => v !== undefined,
    );
    // Indicators are latest-first; keep the first (freshest) row per year.
    if (hasData && !byYear.has(year)) byYear.set(year, fy);
  }
  return [...byYear.values()].sort((a, b) => b.year - a.year);
}

// ---------------------------------------------------------------- fetching

/**
 * Fetch filed financials for one German company: resolve the OpenRegister
 * company id via autocomplete (1 credit, refusal-first matching), then pull
 * the financials endpoint (10 credits). Never fabricates: no filing, no
 * confident match, or provider trouble all return honest non-results.
 */
export async function fetchGermanFinancials(company: {
  registryKey: string;
  name: string;
}): Promise<OpenRegisterResult> {
  if (!openRegisterEnabled()) return { ok: false, conclusive: false, reason: "OPENREGISTER_API_KEY not set" };

  const search = await politeJson<{ results: OrSearchHit[] }>(
    `${API_BASE}/v1/autocomplete/company?query=${encodeURIComponent(company.name)}`,
    { allowedHosts: [API_HOST], headers: authHeaders(), ttlMs: 24 * 3600 * 1000 },
  );
  if (search.status === 401) return { ok: false, conclusive: false, reason: "openregister: API key rejected (401)" };
  if (search.status === 402) return { ok: false, conclusive: false, reason: "openregister: out of credits (402)" };
  if (search.status === 429) return { ok: false, conclusive: false, reason: "openregister: rate limited (429)" };
  if (search.status !== 200 || !search.data) {
    return { ok: false, conclusive: false, reason: `openregister: search HTTP ${search.status}` };
  }

  const match = chooseOpenRegisterMatch(company, search.data.results ?? []);
  if ("refused" in match) return { ok: false, conclusive: true, reason: match.refused };

  const fin = await politeJson<OrFinancialsResponse>(
    `${API_BASE}/v1/company/${encodeURIComponent(match.companyId)}/financials`,
    { allowedHosts: [API_HOST], headers: authHeaders(), ttlMs: 24 * 3600 * 1000 },
  );
  if (fin.status === 404) return { ok: false, conclusive: true, reason: "no financial reports on file" };
  if (fin.status === 402) return { ok: false, conclusive: false, reason: "openregister: out of credits (402)" };
  if (fin.status === 429) return { ok: false, conclusive: false, reason: "openregister: rate limited (429)" };
  if (fin.status !== 200 || !fin.data) {
    return { ok: false, conclusive: false, reason: `openregister: financials HTTP ${fin.status}` };
  }

  const years = indicatorsToYears(fin.data);
  if (years.length === 0) return { ok: false, conclusive: true, reason: "reports exist but carry no usable indicators" };

  const filings = fin.data.reports
    .filter((r) => !r.consolidated)
    .map((r) => `FY→${r.report_end_date} (${r.report_id.slice(0, 8)})`)
    .join(", ");
  const prov: Provenance = {
    source: "openregister",
    // Provider ref + underlying filing references (memo §5): the API
    // resource plus each Bundesanzeiger-derived report's end date and id.
    ref: `${API_BASE}/v1/company/${match.companyId}/financials — Bundesanzeiger filings: ${filings}`,
    fetchedAt: nowIso(),
    method: "structured_parse",
  };
  return { ok: true, years, prov, companyId: match.companyId };
}

// ---------------------------------------------------------------- step

function parseProv(raw: string): Record<string, Provenance> {
  try {
    return JSON.parse(raw) as Record<string, Provenance>;
  } catch {
    return {};
  }
}

/** Is an OpenRegister lookup due for this company row? (No fetch, pure read.) */
export function openRegisterLookupDue(
  row: { registryKey: string; provJson: string },
  financialsCount: number,
  now = Date.now(),
): boolean {
  if (!openRegisterEnabled()) return false;
  if (!row.registryKey.startsWith("DE:")) return false;
  if (financialsCount > 0) return false; // filed data present — nothing to add
  const last = parseProv(row.provJson)[LOOKUP_PROV_KEY]?.fetchedAt;
  if (!last) return true;
  const age = now - new Date(last).getTime();
  return !Number.isFinite(age) || age > LOOKUP_TTL_MS;
}

/** Record a conclusive lookup (found or observed absence) in provJson. */
function recordLookup(db: DB, companyId: number, detail: string): void {
  const row = db
    .select({ provJson: schema.companies.provJson })
    .from(schema.companies)
    .where(eq(schema.companies.id, companyId))
    .get();
  if (!row) return;
  const prov = parseProv(row.provJson);
  prov[LOOKUP_PROV_KEY] = {
    source: "openregister",
    ref: detail,
    fetchedAt: nowIso(),
    method: "structured_parse",
  };
  db.update(schema.companies)
    .set({ provJson: JSON.stringify(prov) })
    .where(eq(schema.companies.id, companyId))
    .run();
}

/**
 * Run the enrichment step for one company: fetch, persist financials rows
 * (source "openregister", upsert on company+year+source), record the lookup.
 * The persisted record is minimal — financials only; identity fields stay
 * owned by their registry provenance (persist.ts merge rule guards them).
 * Returns true when filed figures were stored.
 */
export async function openRegisterStep(
  db: DB,
  companyRow: { id: number; registryKey: string; country: string; name: string },
): Promise<boolean> {
  const res = await fetchGermanFinancials(companyRow);
  if (res.ok) {
    const minimal: NormalizedCompany = {
      registryKey: companyRow.registryKey,
      country: companyRow.country,
      name: { value: companyRow.name, prov: res.prov },
      financials: { years: res.years, prov: res.prov },
    };
    persistCompany(db, minimal);
    recordLookup(db, companyRow.id, `matched ${res.companyId}: ${res.years.length} filed year(s)`);
    return true;
  }
  if (res.conclusive) recordLookup(db, companyRow.id, res.reason);
  return false;
}
