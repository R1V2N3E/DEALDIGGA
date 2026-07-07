import { and, eq, inArray } from "drizzle-orm";
import type { DB } from "@/db";
import { nowIso, schema } from "@/db";
import { bundleToNormalized, thesisToBuyBox, type CompanyRow } from "@/db/mappers";
import { computeScore } from "@/scoring";
import { CONNECTORS } from "./index";
import type { ConnectorSearchQuery } from "./types";
import { persistCompany } from "./persist";
import { probeWebsite } from "./websignal";

/**
 * Scan orchestration: thesis -> connector queries -> persist -> enrich ->
 * score -> alerts. Caps and small concurrency keep each scan polite.
 */

const SEARCH_LIMIT_PER_CONNECTOR = 40;
const ENRICH_CAP_PER_CONNECTOR = 18;
const WEB_PROBE_CAP = 10;
const ENRICH_CONCURRENCY = 3;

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
  return { company, officers: officerRows, financials: financialRows };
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
    const matchCandidates: { companyId: number; name: string; composite: number; fit: number; sellability: number; confidence: number }[] = [];

    for (const companyRow of scorable) {
      const nc = bundleToNormalized(loadBundle(db, companyRow));
      const result = computeScore(nc, buyBox, now);
      const existing = db
        .select()
        .from(schema.scores)
        .where(and(eq(schema.scores.companyId, companyRow.id), eq(schema.scores.thesisId, thesisId)))
        .get();

      db.insert(schema.scores)
        .values({
          companyId: companyRow.id,
          thesisId,
          fit: result.fit,
          sellability: result.sellability,
          confidence: result.confidence,
          composite: result.composite,
          signalsJson: JSON.stringify(result.signals),
          computedAt: nowIso(),
        })
        .onConflictDoUpdate({
          target: [schema.scores.companyId, schema.scores.thesisId],
          set: {
            fit: result.fit,
            sellability: result.sellability,
            confidence: result.confidence,
            composite: result.composite,
            signalsJson: JSON.stringify(result.signals),
            computedAt: nowIso(),
          },
        })
        .run();
      scored++;

      const isNewTouch = touchedIds.has(companyRow.id);
      if (!existing && isNewTouch && result.composite >= 70) {
        newMatches++;
        matchCandidates.push({
          companyId: companyRow.id,
          name: companyRow.name,
          composite: result.composite,
          fit: result.fit,
          sellability: result.sellability,
          confidence: result.confidence,
        });
      } else if (existing && Math.abs(existing.composite - result.composite) >= 8) {
        db.insert(schema.alerts)
          .values({
            type: "score_change",
            title: `${companyRow.name}: score ${existing.composite} → ${result.composite}`,
            body: `Signals changed on thesis "${thesis.name}".`,
            companyId: companyRow.id,
            thesisId,
            createdAt: nowIso(),
          })
          .run();
      }
    }

    // Alert only the strongest new matches to keep the watchtower meaningful.
    const topMatches = matchCandidates.sort((a, b) => b.composite - a.composite).slice(0, 10);
    for (const m of topMatches) {
      db.insert(schema.alerts)
        .values({
          type: "new_match",
          title: `New match: ${m.name} scores ${m.composite}`,
          body: `Fit ${m.fit} · Sellability ${m.sellability} · Confidence ${m.confidence} — matched thesis "${thesis.name}".`,
          companyId: m.companyId,
          thesisId,
          createdAt: nowIso(),
        })
        .run();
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
        }.`,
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

  if (companyRow.website) {
    const signal = await probeWebsite(companyRow.website);
    db.update(schema.companies)
      .set({
        webOk: signal.ok,
        webHttpStatus: signal.httpStatus,
        webTitle: signal.title,
        webCopyrightYear: signal.copyrightYear,
        webLastModified: signal.lastModified,
        webFetchedAt: signal.fetchedAt,
      })
      .where(eq(schema.companies.id, companyId))
      .run();
    enriched.push("websignal");
  }

  // Rescore against all active theses.
  const allTheses = db.select().from(schema.theses).where(eq(schema.theses.active, true)).all();
  const bundle = loadBundle(
    db,
    db.select().from(schema.companies).where(eq(schema.companies.id, companyId)).get() as CompanyRow,
  );
  const freshNc = bundleToNormalized(bundle);
  for (const t of allTheses) {
    const result = computeScore(freshNc, thesisToBuyBox(t));
    db.insert(schema.scores)
      .values({
        companyId,
        thesisId: t.id,
        fit: result.fit,
        sellability: result.sellability,
        confidence: result.confidence,
        composite: result.composite,
        signalsJson: JSON.stringify(result.signals),
        computedAt: nowIso(),
      })
      .onConflictDoUpdate({
        target: [schema.scores.companyId, schema.scores.thesisId],
        set: {
          fit: result.fit,
          sellability: result.sellability,
          confidence: result.confidence,
          composite: result.composite,
          signalsJson: JSON.stringify(result.signals),
          computedAt: nowIso(),
        },
      })
      .run();
  }

  return { enriched };
}
