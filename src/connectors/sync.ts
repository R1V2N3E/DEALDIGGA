import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { DB } from "@/db";
import { nowIso, schema } from "@/db";
import { computeCohortStats } from "@/db/cohort";
import { bundleToNormalized, thesisToBuyBox, type CompanyRow } from "@/db/mappers";
import { computeDealScore } from "@/scoring";
import type { DealScoreResult } from "@/lib/types";
import { isNameSafeForEntityMatch, normalizeCompanyName } from "@/lib/entity-match";
import { CONNECTORS } from "./index";
import type { ConnectorSearchQuery } from "./types";
import { persistCompany, persistPatentScan, persistWebScan } from "./persist";
import { probeWebsite } from "./websignal";
import { scanPatents } from "./patentscan";
import { scanWebsite, websiteFromEmail } from "./webscan";

/**
 * Scan orchestration: thesis -> connector queries -> persist -> enrich ->
 * score -> alerts -> enrichment-queue drain. Caps and small concurrency keep
 * each scan polite.
 */

const SEARCH_LIMIT_PER_CONNECTOR = 40;
const ENRICH_CAP_PER_CONNECTOR = 18;
const WEB_PROBE_CAP = 10;
const ENRICH_CONCURRENCY = 3;
/** Enrichment-queue batch per scan: ≤7 page fetches each keeps a scan polite. */
const QUEUE_BATCH_PER_SCAN = 8;
/** Re-scan a company website at most once per week (matches the crawl TTL). */
const WEBSCAN_MIN_AGE_MS = 7 * 24 * 3600 * 1000;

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

export async function runScan(db: DB, thesisId: number): Promise<ScanResult> {
  const started = Date.now();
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
    for (const connector of CONNECTORS) {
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
        limit: SEARCH_LIMIT_PER_CONNECTOR,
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

    for (const connector of CONNECTORS) {
      if (!connector.enrich) continue;
      const s = stats[connector.id];
      if (!s) continue;

      const candidates = touched
        .filter((c) => {
          const sourcePrefix = connector.id === "gleif" ? "LEI:" : connector.id === "brreg" ? "NO:" : connector.id === "recherche-entreprises" ? "FR:" : "DK:";
          if (!c.registryKey.startsWith(sourcePrefix)) return false;
          const bundle = loadBundle(db, c);
          const needsOfficers = bundle.officers.length === 0;
          const needsFinancials = bundle.financials.length === 0;
          const needsOwnership = c.inGroup === null && c.ownedByNaturalPersons === null;
          return needsOfficers || needsFinancials || needsOwnership;
        })
        .slice(0, ENRICH_CAP_PER_CONNECTOR);

      await mapWithConcurrency(candidates, ENRICH_CONCURRENCY, async (companyRow) => {
        try {
          const nc = bundleToNormalized(loadBundle(db, companyRow));
          const patch = await connector.enrich!(nc);
          if (Object.keys(patch).length > 0) {
            persistCompany(db, { ...nc, ...patch, registryKey: nc.registryKey });
            s.enriched++;
          }
        } catch {
          s.warnings.push(`enrich failed for ${companyRow.registryKey}`);
        }
      });
    }

    // ---- website freshness probes ----
    const webCandidates = touched
      .filter((c) => c.website && !c.webFetchedAt)
      .slice(0, WEB_PROBE_CAP);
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
      const queue = await processEnrichmentQueue(db, { thesisId, limit: QUEUE_BATCH_PER_SCAN });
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
  /** Conclusive EPO patent lookups (P1-06), including 0-match absences. */
  patentsScanned: number;
  /** Companies where the lookup matched ≥1 EP application. */
  patentsMatched: number;
  rescored: number;
  newlyRanked: { companyId: number; name: string; dealScore?: number }[];
}

function connectorForKey(registryKey: string) {
  return CONNECTORS.find((c) => {
    const prefix =
      c.id === "gleif" ? "LEI:" : c.id === "brreg" ? "NO:" : c.id === "recherche-entreprises" ? "FR:" : "DK:";
    return registryKey.startsWith(prefix);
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
  opts: { thesisId?: number; limit?: number } = {},
): Promise<EnrichmentQueueResult> {
  const limit = opts.limit ?? QUEUE_BATCH_PER_SCAN;
  const result: EnrichmentQueueResult = {
    processed: 0,
    webscanned: 0,
    connectorEnriched: 0,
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
  }[] = [];
  const seenCompanies = new Set<number>();
  for (const item of queue) {
    if (seenCompanies.has(item.company.id)) continue;
    const scannedAt = item.company.webScannedAt ? new Date(item.company.webScannedAt).getTime() : 0;
    const webscanDue =
      Boolean(item.company.website || websiteFromEmail(item.company.email)) &&
      now - scannedAt > WEBSCAN_MIN_AGE_MS;

    // Connector depth is due only while it can still deliver something new —
    // prevents the queue from burning its batch on no-op re-enrichment.
    const connector = connectorForKey(item.company.registryKey);
    let connectorDue = false;
    if (connector?.enrich) {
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
      connectorDue =
        bundle.officers.length === 0 ||
        bundle.financials.length === 0 ||
        (item.company.inGroup === null && item.company.ownedByNaturalPersons === null) ||
        missingRatioDepth ||
        websiteDiscoveryDue;
    }

    // Patent scan (P1-06): once per company, and only for names distinctive
    // enough for conservative matching — generic names stay unknown forever.
    const patentsDue =
      !item.company.patentsScannedAt &&
      isNameSafeForEntityMatch(normalizeCompanyName(item.company.name));

    if (!webscanDue && !connectorDue && !patentsDue) continue; // nothing new to fetch
    seenCompanies.add(item.company.id);
    candidates.push({ ...item, webscanDue, connectorDue, patentsDue });
  }
  // Websites are the highest-DC-yield source (they fill AQ-durability and SO
  // gaps that registry depth cannot) — webscan-due companies go first.
  const batch = [
    ...candidates.filter((c) => c.webscanDue),
    ...candidates.filter((c) => !c.webscanDue),
  ].slice(0, limit);

  for (const { score, company, connectorDue, patentsDue } of batch) {
    result.processed++;

    // 1. Source-connector depth (FR filed ratios + ADEME website discovery,
    //    NO accounts, GLEIF relations) — first, so a website discovered here
    //    is webscanned in the same pass.
    const connector = connectorForKey(company.registryKey);
    if (connector?.enrich && connectorDue) {
      try {
        const nc = bundleToNormalized(loadBundle(db, company));
        const patch = await connector.enrich(nc);
        if (Object.keys(patch).length > 0) {
          persistCompany(db, { ...nc, ...patch, registryKey: nc.registryKey });
          result.connectorEnriched++;
        }
      } catch {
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

    // 2. Website deep scan (robots-aware, evidence-backed facts) on the
    //    reloaded row — picks up a website discovered in step 1.
    const freshCompany =
      db.select().from(schema.companies).where(eq(schema.companies.id, company.id)).get() ?? company;
    const scannedAt = freshCompany.webScannedAt ? new Date(freshCompany.webScannedAt).getTime() : 0;
    if (now - scannedAt > WEBSCAN_MIN_AGE_MS) {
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
    const prefix =
      connector.id === "gleif" ? "LEI:" : connector.id === "brreg" ? "NO:" : connector.id === "recherche-entreprises" ? "FR:" : "DK:";
    if (!companyRow.registryKey.startsWith(prefix)) continue;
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
  const allTheses = db.select().from(schema.theses).where(eq(schema.theses.active, true)).all();
  const bundle = loadBundle(
    db,
    db.select().from(schema.companies).where(eq(schema.companies.id, companyId)).get() as CompanyRow,
  );
  const freshNc = bundleToNormalized(bundle);
  for (const t of allTheses) {
    const result = computeDealScore(freshNc, thesisToBuyBox(t), new Date(), t.updatedAt);
    writeScore(db, companyId, t.id, result);
  }

  return { enriched };
}
