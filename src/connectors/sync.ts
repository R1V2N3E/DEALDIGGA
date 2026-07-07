import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { nowIso, schema } from "@/db";
import { computeCohortStats } from "@/db/cohort";
import { bundleToNormalized, thesisToBuyBox, type CompanyRow } from "@/db/mappers";
import { computeDealScore } from "@/scoring";
import type { DealScoreResult } from "@/lib/types";
import { isNameSafeForEntityMatch, normalizeCompanyName } from "@/lib/entity-match";
import type { ScanConfig, ScanSourceId } from "@/lib/scan-config";
import { loadScanConfig } from "@/db/scan-config";
import { CONNECTORS } from "./index";
import type { Connector, ConnectorSearchQuery } from "./types";
import { persistCompany, persistPatentScan, persistWebScan } from "./persist";
import { openRegisterEnabled, openRegisterLookupDue, openRegisterStep } from "./openregister";
import { probeWebsite } from "./websignal";
import { scanPatents } from "./patentscan";
import { scanWebsite, websiteFromEmail } from "./webscan";

/**
 * Scan orchestration: thesis -> connector queries -> persist -> enrich ->
 * score -> alerts -> enrichment-queue drain. Per-scan caps come from the
 * settings-KV scan config (src/lib/scan-config.ts, clamped to hard
 * ceilings); per-request politeness (throttle/cache/SSRF) stays in
 * src/connectors/http.ts and is not configurable.
 */

const ENRICH_CONCURRENCY = 3;
/** Re-scan a company website at most once per week (matches the crawl TTL). */
const WEBSCAN_MIN_AGE_MS = 7 * 24 * 3600 * 1000;

/**
 * Depth attempts that yielded nothing (empty patch or error), per process:
 * companyId -> timestamp. Without this, a company whose source publishes no
 * officers/financials/ownership stays "due" forever and the queue drain
 * never terminates. In-memory on purpose — observed absence of OPTIONAL
 * depth data is not a fact we persist, and a retry after a restart or a day
 * is exactly the polite cadence we want.
 */
const EMPTY_ENRICH_TTL_MS = 24 * 3600 * 1000;
const globalSync = globalThis as unknown as {
  __dsEmptyEnrichMemo?: Map<number, number>;
  __dsWebscanAttemptMemo?: Map<number, number>;
  __dsPatentAttemptMemo?: Map<number, number>;
};
const emptyEnrichMemo = (globalSync.__dsEmptyEnrichMemo ??= new Map<number, number>());
/**
 * Failed webscans of DERIVED (e-mail-domain) websites persist nothing by
 * design — this memo stops the queue from retrying them within the same day
 * so a drain loop terminates.
 */
const webscanAttemptMemo = (globalSync.__dsWebscanAttemptMemo ??= new Map<number, number>());
/** Same for INCONCLUSIVE patent lookups (stay unknown, never persisted). */
const patentAttemptMemo = (globalSync.__dsPatentAttemptMemo ??= new Map<number, number>());

/** Connectors enabled by the scan config (source on/off switches). */
function enabledConnectors(cfg: ScanConfig): Connector[] {
  return CONNECTORS.filter((c) => cfg.sources[c.id as ScanSourceId] !== false);
}

/** registryKey prefix per issuing connector — the enrichment routing table. */
const KEY_PREFIX_BY_CONNECTOR: Record<string, string> = {
  gleif: "LEI:",
  brreg: "NO:",
  "recherche-entreprises": "FR:",
  cvrapi: "DK:",
  "de-handelsregister": "DE:",
};

/**
 * Per-connector depth-batch override. The German portal's ToS cap (60
 * requests/hour, ~4 requests per company) means its per-scan depth batch
 * must stay tiny regardless of the configurable cap — the connector's own
 * budget module is the hard stop, this keeps scans from even trying more.
 */
const ENRICH_BATCH_OVERRIDE: Record<string, number> = {
  "de-handelsregister": 4,
};

/** Queue-drain slots per batch for the German source (~4 requests each). */
const DE_QUEUE_SLOTS_PER_BATCH = 2;

/**
 * OpenRegister financials lookups per queue batch (P3-02c): each costs ~11
 * credits (autocomplete + financials) against the monthly credit budget —
 * capped so one drain never burns the month.
 */
const OPENREGISTER_SLOTS_PER_BATCH = 3;

export interface ConnectorStats {
  found: number;
  created: number;
  updated: number;
  enriched: number;
  warnings: string[];
}

export interface ScanResult {
  syncRunId: number;
  thesisId: number;
  stats: Record<string, ConnectorStats>;
  scored: number;
  newMatches: number;
  durationMs: number;
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let index = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const i = index++;
      results[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return results;
}

/** Persist one DealScoreResult; legacy-model columns are nulled on rewrite. */
function writeScore(db: DB, companyId: number, thesisId: number, result: DealScoreResult): void {
  const dims = Object.fromEntries(result.dimensions.map((d) => [d.id, d.score ?? null]));
  const row = {
    fit: null,
    sellability: null,
    confidence: null,
    composite: null,
    signalsJson: null,
    aq: (dims.aq ?? null) as number | null,
    cp: (dims.cp ?? null) as number | null,
    so: (dims.so ?? null) as number | null,
    dc: result.dataConfidence,
    dealScore: result.dealScore ?? null,
    dealScoreRaw: result.dealScoreRaw ?? null,
    tier: result.tier ?? null,
    status: result.status,
    statusReason: result.statusReason ?? null,
    flagsJson: JSON.stringify(result.flags),
    resultJson: JSON.stringify(result),
    frameworkVersion: result.frameworkVersion,
    thesisVersion: result.thesisVersion ?? null,
    computedAt: nowIso(),
  };
  db.insert(schema.scores)
    .values({ companyId, thesisId, ...row })
    .onConflictDoUpdate({
      target: [schema.scores.companyId, schema.scores.thesisId],
      set: row,
    })
    .run();
}

function loadBundle(db: DB, company: CompanyRow) {
  const officerRows = db
    .select()
    .from(schema.officers)
    .where(eq(schema.officers.companyId, company.id))
    .all();
  const financialRows = db
    .select()
    .from(schema.financials)
    .where(eq(schema.financials.companyId, company.id))
    .all();
  const webSignalRows = db
    .select()
    .from(schema.webSignals)
    .where(eq(schema.webSignals.companyId, company.id))
    .all();
  const patentRows = db
    .select()
    .from(schema.patents)
    .where(eq(schema.patents.companyId, company.id))
    .all();
  return {
    company,
    officers: officerRows,
    financials: financialRows,
    webSignals: webSignalRows,
    patents: patentRows,
    cohort: computeCohortStats(db, company),
  };
}

/**
 * Website enrichment scan for one company (P1-05): pick the registry website
 * (or derive one from the contact e-mail domain), run the robots-aware
 * polite crawl, and persist the evidence-backed facts. Returns true when a
 * scan ran and produced facts.
 */
async function webscanCompany(db: DB, companyRow: CompanyRow): Promise<boolean> {
  const derived = !companyRow.website;
  const target = companyRow.website ?? websiteFromEmail(companyRow.email);
  if (!target) return false;

  const officerNames = db
    .select({ name: schema.officers.name })
    .from(schema.officers)
    .where(and(eq(schema.officers.companyId, companyRow.id), eq(schema.officers.active, true)))
    .all()
    .map((o) => o.name);

  const scan = await scanWebsite(target, { officerNames });
  if (!scan.ok && derived) return false; // unconfirmed derived domain — store nothing
  persistWebScan(db, companyRow.id, scan, { websiteDiscovered: derived });
  return scan.ok && scan.facts.length > 0;
}

export async function runScan(
  db: DB,
  thesisId: number,
  opts: { config?: ScanConfig } = {},
): Promise<ScanResult> {
  const started = Date.now();
  const cfg = opts.config ?? loadScanConfig(db);
  const connectors = enabledConnectors(cfg);
  const thesis = db.select().from(schema.theses).where(eq(schema.theses.id, thesisId)).get();
  if (!thesis) throw new Error(`Thesis ${thesisId} not found`);
  const buyBox = thesisToBuyBox(thesis);

  const run = db
    .insert(schema.syncRuns)
    .values({ thesisId, status: "running", startedAt: nowIso() })
    .returning({ id: schema.syncRuns.id })
    .get();

  const stats: Record<string, ConnectorStats> = {};
  const touchedIds = new Set<number>();

  try {
    // ---- search + persist ----
    for (const connector of connectors) {
      const countries = buyBox.countries.filter((c) => connector.searchCountries.includes(c));
      if (countries.length === 0) continue;
      const s: ConnectorStats = { found: 0, created: 0, updated: 0, enriched: 0, warnings: [] };
      stats[connector.id] = s;

      const query: ConnectorSearchQuery = {
        countries,
        naceCodes: buyBox.naceCodes,
        keywords: buyBox.keywords,
        employeesMin: buyBox.employeesMin,
        employeesMax: buyBox.employeesMax,
        limit: cfg.searchLimitPerConnector,
      };
      try {
        const result = await connector.search(query);
        s.warnings.push(...result.warnings);
        s.found = result.companies.length;
        for (const nc of result.companies) {
          const res = persistCompany(db, nc);
          touchedIds.add(res.companyId);
          if (res.created) s.created++;
          else s.updated++;
        }
      } catch (err) {
        s.warnings.push(`search failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // ---- enrich (officers / financials / ownership) ----
    const touched = touchedIds.size
      ? db
          .select()
          .from(schema.companies)
          .where(inArray(schema.companies.id, [...touchedIds]))
          .all()
      : [];

    for (const connector of connectors) {
      if (!connector.enrich) continue;
      const s = stats[connector.id];
      if (!s) continue;

      const candidates = touched
        .filter((c) => {
          const sourcePrefix = KEY_PREFIX_BY_CONNECTOR[connector.id];
          if (!sourcePrefix || !c.registryKey.startsWith(sourcePrefix)) return false;
          const bundle = loadBundle(db, c);
          // Only count a gap as "needs enrichment" when this source can
          // actually fill it — GLEIF has no officers/financials endpoint, so
          // those gaps must not keep its companies due forever.
          if (Date.now() - (emptyEnrichMemo.get(c.id) ?? 0) <= EMPTY_ENRICH_TTL_MS) return false;
          const needsOfficers =
            connector.capabilities.includes("officers") && bundle.officers.length === 0;
          const needsFinancials =
            connector.capabilities.includes("financials") && bundle.financials.length === 0;
          const needsOwnership =
            connector.capabilities.includes("ownership") &&
            c.inGroup === null &&
            c.ownedByNaturalPersons === null;
          return needsOfficers || needsFinancials || needsOwnership;
        })
        .slice(0, Math.min(cfg.enrichCapPerConnector, ENRICH_BATCH_OVERRIDE[connector.id] ?? Infinity));

      await mapWithConcurrency(candidates, ENRICH_CONCURRENCY, async (companyRow) => {
        try {
          const nc = bundleToNormalized(loadBundle(db, companyRow));
          const patch = await connector.enrich!(nc);
          if (Object.keys(patch).length > 0) {
            persistCompany(db, { ...nc, ...patch, registryKey: nc.registryKey });
            s.enriched++;
          } else {
            emptyEnrichMemo.set(companyRow.id, Date.now());
          }
        } catch {
          emptyEnrichMemo.set(companyRow.id, Date.now());
          s.warnings.push(`enrich failed for ${companyRow.registryKey}`);
        }
      });
    }

    // ---- website freshness probes ----
    const webCandidates = touched
      .filter((c) => c.website && !c.webFetchedAt)
      .slice(0, cfg.webProbeCap);
    await mapWithConcurrency(webCandidates, ENRICH_CONCURRENCY, async (companyRow) => {
      const signal = await probeWebsite(companyRow.website as string);
      db.update(schema.companies)
        .set({
          webOk: signal.ok,
          webHttpStatus: signal.httpStatus,
          webTitle: signal.title,
          webCopyrightYear: signal.copyrightYear,
          webLastModified: signal.lastModified,
          webFetchedAt: signal.fetchedAt,
        })
        .where(eq(schema.companies.id, companyRow.id))
        .run();
    });

    // ---- score every company in thesis geographies ----
    const scorable = buyBox.countries.length
      ? db
          .select()
          .from(schema.companies)
          .where(inArray(schema.companies.country, buyBox.countries))
          .all()
      : db.select().from(schema.companies).all();

    let scored = 0;
    let newMatches = 0;
    const now = new Date();
    const matchCandidates: { companyId: number; name: string; result: DealScoreResult }[] = [];

    for (const companyRow of scorable) {
      const nc = bundleToNormalized(loadBundle(db, companyRow));
      const result = computeDealScore(nc, buyBox, now, thesis.updatedAt);
      const existing = db
        .select()
        .from(schema.scores)
        .where(and(eq(schema.scores.companyId, companyRow.id), eq(schema.scores.thesisId, thesisId)))
        .get();

      writeScore(db, companyRow.id, thesisId, result);
      scored++;

      const isNewTouch = touchedIds.has(companyRow.id);
      const newScore = result.dealScore;
      if (!existing && isNewTouch && result.status === "ranked" && newScore !== undefined && newScore >= 70) {
        newMatches++;
        matchCandidates.push({ companyId: companyRow.id, name: companyRow.name, result });
      } else if (
        existing?.dealScore != null &&
        newScore !== undefined &&
        Math.abs(existing.dealScore - newScore) >= 8
      ) {
        db.insert(schema.alerts)
          .values({
            type: "score_change",
            title: `${companyRow.name}: DealScore ${existing.dealScore} → ${newScore}`,
            body: `Signals changed on thesis "${thesis.name}".`,
            companyId: companyRow.id,
            thesisId,
            createdAt: nowIso(),
          })
          .run();
      }
    }

    // Alert only the strongest new matches to keep the watchtower meaningful.
    const topMatches = matchCandidates
      .sort((a, b) => (b.result.dealScore ?? 0) - (a.result.dealScore ?? 0))
      .slice(0, 10);
    for (const m of topMatches) {
      const dims = Object.fromEntries(m.result.dimensions.map((d) => [d.id, d.score]));
      db.insert(schema.alerts)
        .values({
          type: "new_match",
          title: `New match: ${m.name} scores ${m.result.dealScore} (tier ${m.result.tier})`,
          body: `AQ ${dims.aq ?? "–"} · CP ${dims.cp ?? "–"} · SO ${dims.so ?? "–"} · DC ${m.result.dataConfidence.toFixed(2)} — matched thesis "${thesis.name}".`,
          companyId: m.companyId,
          thesisId,
          createdAt: nowIso(),
        })
        .run();
    }

    // ---- enrichment-queue drain: deep-enrich a polite batch of "enrich"
    // companies (webscan + connector depth), re-score, alert on crossings.
    let queueSummary = "";
    try {
      const queue = await processEnrichmentQueue(db, { thesisId, limit: cfg.queueBatchPerScan, config: cfg });
      if (queue.processed > 0) {
        queueSummary = ` Enrichment queue: ${queue.processed} processed, ${queue.newlyRanked.length} newly ranked.`;
      }
    } catch {
      queueSummary = " Enrichment queue: failed this run.";
    }

    const durationMs = Date.now() - started;
    db.update(schema.syncRuns)
      .set({ status: "done", finishedAt: nowIso(), statsJson: JSON.stringify(stats) })
      .where(eq(schema.syncRuns.id, run.id))
      .run();

    const totalFound = Object.values(stats).reduce((a, s) => a + s.found, 0);
    db.insert(schema.alerts)
      .values({
        type: "sync",
        title: `Scan finished: ${totalFound} companies from ${Object.keys(stats).length} live sources`,
        body: `Thesis "${thesis.name}" — ${scored} companies rescored, ${newMatches} new matches ≥70${
          newMatches > topMatches.length ? ` (alerting top ${topMatches.length})` : ""
        }.${queueSummary}`,
        thesisId,
        createdAt: nowIso(),
      })
      .run();

    return { syncRunId: run.id, thesisId, stats, scored, newMatches, durationMs };
  } catch (err) {
    db.update(schema.syncRuns)
      .set({
        status: "error",
        finishedAt: nowIso(),
        statsJson: JSON.stringify(stats),
        error: err instanceof Error ? err.message : String(err),
      })
      .where(eq(schema.syncRuns.id, run.id))
      .run();
    throw err;
  }
}

// ---------------------------------------------------------------- queue

export interface EnrichmentQueueResult {
  /** Companies pulled from the queue this batch. */
  processed: number;
  webscanned: number;
  connectorEnriched: number;
  /** Companies that got filed financials from OpenRegister (P3-02c). */
  financialsEnriched: number;
  /** Conclusive EPO patent lookups (P1-06), including 0-match absences. */
  patentsScanned: number;
  /** Companies where the lookup matched ≥1 EP application. */
  patentsMatched: number;
  rescored: number;
  newlyRanked: { companyId: number; name: string; dealScore?: number }[];
}

function connectorForKey(registryKey: string) {
  return CONNECTORS.find((c) => {
    const prefix = KEY_PREFIX_BY_CONNECTOR[c.id];
    return Boolean(prefix) && registryKey.startsWith(prefix);
  });
}

/**
 * Enrichment queue consumer (P1-05): companies routed to "enrich" by the D1
 * rule get the deep enrichment pass — a robots-aware website scan (when a
 * site is known or derivable from the contact e-mail domain) plus the
 * source connector's depth endpoints (e.g. FR filed ratios) — then a
 * re-score against the thesis. Crossing into "ranked" raises an alert on
 * the existing alert path.
 *
 * Batch-limited (default 8) and freshness-guarded (webscan ≤ 1×/week per
 * company) so repeated scans stay polite. Highest-DC-first: companies
 * closest to the D1 floor rank first.
 */
export async function processEnrichmentQueue(
  db: DB,
  opts: { thesisId?: number; limit?: number; config?: ScanConfig } = {},
): Promise<EnrichmentQueueResult> {
  const cfg = opts.config ?? loadScanConfig(db);
  const limit = opts.limit ?? cfg.queueBatchPerScan;
  const sourceEnabled = (c: Connector | undefined) =>
    Boolean(c) && cfg.sources[(c as Connector).id as ScanSourceId] !== false;
  const result: EnrichmentQueueResult = {
    processed: 0,
    webscanned: 0,
    connectorEnriched: 0,
    financialsEnriched: 0,
    patentsScanned: 0,
    patentsMatched: 0,
    rescored: 0,
    newlyRanked: [],
  };

  const conditions = [eq(schema.scores.status, "enrich")];
  if (opts.thesisId !== undefined) conditions.push(eq(schema.scores.thesisId, opts.thesisId));

  const queue = db
    .select({ score: schema.scores, company: schema.companies })
    .from(schema.scores)
    .innerJoin(schema.companies, eq(schema.scores.companyId, schema.companies.id))
    .where(and(...conditions))
    .orderBy(desc(schema.scores.dc), asc(schema.scores.computedAt))
    .all();

  const now = Date.now();
  const candidates: {
    score: typeof queue[number]["score"];
    company: CompanyRow;
    webscanDue: boolean;
    connectorDue: boolean;
    patentsDue: boolean;
    financialsDue: boolean;
  }[] = [];
  const seenCompanies = new Set<number>();
  for (const item of queue) {
    if (seenCompanies.has(item.company.id)) continue;
    const scannedAt = Math.max(
      item.company.webScannedAt ? new Date(item.company.webScannedAt).getTime() : 0,
      webscanAttemptMemo.get(item.company.id) ?? 0,
    );
    const webscanDue =
      Boolean(item.company.website || websiteFromEmail(item.company.email)) &&
      now - scannedAt > WEBSCAN_MIN_AGE_MS;

    // Connector depth is due only while it can still deliver something new —
    // prevents the queue from burning its batch on no-op re-enrichment.
    const connector = connectorForKey(item.company.registryKey);
    let connectorDue = false;
    const lastEmptyAttempt = emptyEnrichMemo.get(item.company.id) ?? 0;
    if (
      connector?.enrich &&
      sourceEnabled(connector) &&
      now - lastEmptyAttempt > EMPTY_ENRICH_TTL_MS
    ) {
      const bundle = loadBundle(db, item.company);
      // Ratio depth is due until the INPI/BCE ratio dataset was actually
      // consulted — rows from it carry a data.economie.gouv.fr ref. Filings
      // that publish no ratio fields must not stay "due" forever.
      const missingRatioDepth =
        item.company.registryKey.startsWith("FR:") &&
        !bundle.financials.some(
          (f) =>
            f.equityRatioPct !== null ||
            f.bfrPctRevenue !== null ||
            f.cafPctRevenue !== null ||
            f.ref.includes("data.economie.gouv.fr"),
        );
      // FR website discovery (P1-06): the ADEME RGE lookup inside the FR
      // connector's enrich is due while the company has no reachable site.
      const websiteDiscoveryDue =
        item.company.registryKey.startsWith("FR:") &&
        !item.company.website &&
        !websiteFromEmail(item.company.email) &&
        !item.company.websiteLookupAt;
      // A gap counts only when this source can actually fill it (a GLEIF
      // stub without officers must not stay due forever — gleif has no
      // officers endpoint).
      connectorDue =
        (connector.capabilities.includes("officers") && bundle.officers.length === 0) ||
        (connector.capabilities.includes("financials") && bundle.financials.length === 0) ||
        (connector.capabilities.includes("ownership") &&
          item.company.inGroup === null &&
          item.company.ownedByNaturalPersons === null) ||
        missingRatioDepth ||
        websiteDiscoveryDue;
    }

    // Patent scan (P1-06): once per company, and only for names distinctive
    // enough for conservative matching — generic names stay unknown forever.
    // Inconclusive lookups back off a day via the attempt memo.
    const patentsDue =
      !item.company.patentsScannedAt &&
      now - (patentAttemptMemo.get(item.company.id) ?? 0) > EMPTY_ENRICH_TTL_MS &&
      isNameSafeForEntityMatch(normalizeCompanyName(item.company.name));

    // German filed financials via OpenRegister (P3-02c) — due while the
    // company has no financials rows and no fresh lookup marker.
    let financialsDue = false;
    if (openRegisterEnabled() && item.company.registryKey.startsWith("DE:")) {
      const finCount =
        db
          .select({ n: sql<number>`count(*)` })
          .from(schema.financials)
          .where(eq(schema.financials.companyId, item.company.id))
          .get()?.n ?? 0;
      financialsDue = openRegisterLookupDue(item.company, finCount, now);
    }

    if (!webscanDue && !connectorDue && !patentsDue && !financialsDue) continue; // nothing new to fetch
    seenCompanies.add(item.company.id);
    candidates.push({ ...item, webscanDue, connectorDue, patentsDue, financialsDue });
  }
  // Websites are the highest-DC-yield source (they fill AQ-durability and SO
  // gaps that registry depth cannot) — webscan-due companies go first.
  let batch = [
    ...candidates.filter((c) => c.webscanDue),
    ...candidates.filter((c) => !c.webscanDue),
  ].slice(0, limit);
  // German register depth is the most expensive fetch in the product (~4
  // portal requests each under a 60/h ToS cap) — cap DE-depth slots per
  // batch so one drain never monopolizes the portal budget. Companies beyond
  // the slots keep their webscan/patent work and requeue for register depth.
  let deSlots = DE_QUEUE_SLOTS_PER_BATCH;
  let openRegisterSlots = OPENREGISTER_SLOTS_PER_BATCH;
  batch = batch
    .map((c) => {
      if (!c.connectorDue || !c.company.registryKey.startsWith("DE:")) return c;
      if (deSlots > 0) {
        deSlots--;
        return c;
      }
      return { ...c, connectorDue: false };
    })
    .map((c) => {
      if (!c.financialsDue) return c;
      if (openRegisterSlots > 0) {
        openRegisterSlots--;
        return c;
      }
      return { ...c, financialsDue: false };
    })
    .filter((c) => c.connectorDue || c.webscanDue || c.patentsDue || c.financialsDue);

  for (const { score, company, connectorDue, patentsDue, financialsDue } of batch) {
    result.processed++;

    // 1. Source-connector depth (FR filed ratios + ADEME website discovery,
    //    NO accounts, GLEIF relations) — first, so a website discovered here
    //    is webscanned in the same pass.
    const connector = connectorForKey(company.registryKey);
    if (connector?.enrich && connectorDue && sourceEnabled(connector)) {
      try {
        const nc = bundleToNormalized(loadBundle(db, company));
        const patch = await connector.enrich(nc);
        if (Object.keys(patch).length > 0) {
          persistCompany(db, { ...nc, ...patch, registryKey: nc.registryKey });
          result.connectorEnriched++;
        } else {
          emptyEnrichMemo.set(company.id, Date.now());
        }
      } catch {
        emptyEnrichMemo.set(company.id, Date.now());
        // best-effort per connector
      }
      // Record the FR website-discovery attempt even when it found nothing,
      // so the queue doesn't re-spend its batch on the same lookup.
      if (
        company.registryKey.startsWith("FR:") &&
        !company.websiteLookupAt &&
        !company.website &&
        !websiteFromEmail(company.email)
      ) {
        db.update(schema.companies)
          .set({ websiteLookupAt: nowIso() })
          .where(eq(schema.companies.id, company.id))
          .run();
      }
    }

    // 1b. German filed financials via OpenRegister (P3-02c): aggregator data
    //     fills only what the register cannot provide (memo §5); on a miss
    //     the estimation ladder stays the honest basis. Conclusive lookups
    //     (found or observed absence) are recorded in provJson so the queue
    //     never re-spends credits inside the 30-day window.
    if (financialsDue) {
      try {
        if (await openRegisterStep(db, company)) result.financialsEnriched++;
      } catch {
        // best-effort: non-conclusive failures retry on a later drain
      }
    }

    // 2. Website deep scan (robots-aware, evidence-backed facts) on the
    //    reloaded row — picks up a website discovered in step 1.
    const freshCompany =
      db.select().from(schema.companies).where(eq(schema.companies.id, company.id)).get() ?? company;
    const scannedAt = Math.max(
      freshCompany.webScannedAt ? new Date(freshCompany.webScannedAt).getTime() : 0,
      webscanAttemptMemo.get(company.id) ?? 0,
    );
    if (now - scannedAt > WEBSCAN_MIN_AGE_MS) {
      webscanAttemptMemo.set(company.id, Date.now());
      try {
        if (await webscanCompany(db, freshCompany)) result.webscanned++;
      } catch {
        // polite failure: attempt recorded via webScannedAt where the fetch ran
      }
    }

    // 3. Patent scan (EPO LOD, conservative applicant matching). Only a
    //    CONCLUSIVE lookup is persisted — failures stay unknown, never
    //    "observed absence".
    if (patentsDue) {
      const scan = await scanPatents(freshCompany.name, freshCompany.country);
      if (scan.ok) {
        persistPatentScan(db, company.id, scan);
        if (scan.patents.length > 0) result.patentsMatched++;
        result.patentsScanned++;
      } else {
        patentAttemptMemo.set(company.id, Date.now());
      }
    }

    // 4. Re-score against the thesis this queue entry belongs to.
    const thesis = db.select().from(schema.theses).where(eq(schema.theses.id, score.thesisId)).get();
    if (!thesis) continue;
    const freshRow = db.select().from(schema.companies).where(eq(schema.companies.id, company.id)).get();
    if (!freshRow) continue;
    const freshNc = bundleToNormalized(loadBundle(db, freshRow));
    const rescored = computeDealScore(freshNc, thesisToBuyBox(thesis), new Date(), thesis.updatedAt);
    writeScore(db, company.id, score.thesisId, rescored);
    result.rescored++;

    // 4. Alert when enrichment lifts a company across the ranking floor.
    if (rescored.status === "ranked") {
      result.newlyRanked.push({ companyId: company.id, name: freshRow.name, dealScore: rescored.dealScore });
      const dims = Object.fromEntries(rescored.dimensions.map((d) => [d.id, d.score]));
      db.insert(schema.alerts)
        .values({
          type: "new_match",
          title: `Enriched into ranking: ${freshRow.name} scores ${rescored.dealScore ?? "–"}${rescored.tier ? ` (tier ${rescored.tier})` : ""}`,
          body: `DataConfidence ${score.dc?.toFixed(2) ?? "–"} → ${rescored.dataConfidence.toFixed(2)} after enrichment. AQ ${dims.aq ?? "–"} · CP ${dims.cp ?? "–"} · SO ${dims.so ?? "–"} — thesis "${thesis.name}".`,
          companyId: company.id,
          thesisId: score.thesisId,
          createdAt: nowIso(),
        })
        .run();
    }
  }

  return result;
}

/** Re-enrich a single company across all capable connectors + web probe. */
export async function enrichCompany(db: DB, companyId: number): Promise<{ enriched: string[] }> {
  const companyRow = db
    .select()
    .from(schema.companies)
    .where(eq(schema.companies.id, companyId))
    .get();
  if (!companyRow) throw new Error(`Company ${companyId} not found`);

  const enriched: string[] = [];
  const nc = bundleToNormalized(loadBundle(db, companyRow));

  for (const connector of CONNECTORS) {
    if (!connector.enrich) continue;
    const prefix = KEY_PREFIX_BY_CONNECTOR[connector.id];
    // GLEIF enriches by LEI, not key prefix: a company whose key was upgraded
    // to its issuing register (e.g. LEI:… -> DE:…) keeps its ownership path,
    // and national-register records with a digits-only registry id get an
    // LEI-discovery attempt (the connector's enrich resolves orgnr/SIREN/CVR
    // to an LEI before fetching ownership; non-matches return empty).
    const applies =
      connector.id === "gleif"
        ? Boolean(nc.lei) ||
          companyRow.registryKey.startsWith("LEI:") ||
          /^\d{6,}$/.test(nc.registryId?.value.replace(/\s+/g, "") ?? "")
        : Boolean(prefix) && companyRow.registryKey.startsWith(prefix);
    if (!applies) continue;
    try {
      const patch = await connector.enrich(nc);
      if (Object.keys(patch).length > 0) {
        persistCompany(db, { ...nc, ...patch, registryKey: nc.registryKey });
        enriched.push(connector.id);
      }
    } catch {
      // best-effort per connector
    }
  }

  // German filed financials (P3-02c): the profile Enrich action consults
  // OpenRegister when the register entry still has no filed accounts.
  if (openRegisterEnabled() && companyRow.registryKey.startsWith("DE:")) {
    const finCount =
      db
        .select({ n: sql<number>`count(*)` })
        .from(schema.financials)
        .where(eq(schema.financials.companyId, companyRow.id))
        .get()?.n ?? 0;
    if (openRegisterLookupDue(companyRow, finCount)) {
      try {
        if (await openRegisterStep(db, companyRow)) enriched.push("openregister");
      } catch {
        // best-effort
      }
    }
  }

  if (companyRow.website || websiteFromEmail(companyRow.email)) {
    try {
      if (await webscanCompany(db, companyRow)) enriched.push("webscan");
    } catch {
      // best-effort
    }
  }

  if (!companyRow.patentsScannedAt && isNameSafeForEntityMatch(normalizeCompanyName(companyRow.name))) {
    const scan = await scanPatents(companyRow.name, companyRow.country);
    if (scan.ok) {
      persistPatentScan(db, companyRow.id, scan);
      if (scan.patents.length > 0) enriched.push("epo-lod");
    }
  }

  // Rescore against all active theses.
  rescoreCompany(db, companyId);

  return { enriched };
}

/** Per-thesis score summary after a rescore (honest DC/status reporting). */
export interface CompanyScoreSummary {
  thesisId: number;
  thesisName: string;
  status: string;
  statusReason?: string;
  dc: number;
  dealScore?: number;
  tier?: string;
}

/**
 * Score one company against every active thesis and persist the results —
 * pure DB + scoring, no network. Companies whose score routes to status
 * "enrich" are thereby in the enrichment queue (the queue IS the set of
 * enrich-status score rows drained by processEnrichmentQueue).
 */
export function rescoreCompany(db: DB, companyId: number): CompanyScoreSummary[] {
  const companyRow = db
    .select()
    .from(schema.companies)
    .where(eq(schema.companies.id, companyId))
    .get();
  if (!companyRow) throw new Error(`Company ${companyId} not found`);
  const allTheses = db.select().from(schema.theses).where(eq(schema.theses.active, true)).all();
  const freshNc = bundleToNormalized(loadBundle(db, companyRow));
  return allTheses.map((t) => {
    const result = computeDealScore(freshNc, thesisToBuyBox(t), new Date(), t.updatedAt);
    writeScore(db, companyId, t.id, result);
    return {
      thesisId: t.id,
      thesisName: t.name,
      status: result.status,
      statusReason: result.statusReason,
      dc: result.dataConfidence,
      dealScore: result.dealScore,
      tier: result.tier,
    };
  });
}
