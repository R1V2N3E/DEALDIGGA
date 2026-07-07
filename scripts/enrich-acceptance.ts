/**
 * Enrichment-wave acceptance run (P1-05, extended for P1-06): drain the
 * enrichment queue against the real company universe on a TEMP COPY of the
 * database, then report the DC distribution before/after, how many companies
 * newly reach ranked, per-source yield (webscan, connector depth, EPO
 * patents, FR website discovery) and the fate of the DC 0.31–0.34 cluster.
 *
 * Live network use is intentional here (that is the point of the task) and
 * stays polite: politeFetch throttles per host, the webscan is robots-aware
 * and capped at ≤7 fetches per company, patent lookups are 1 request per
 * company, and the batch size is bounded.
 *
 * Usage:
 *   mkdir -p /tmp/dealdigga-p106
 *   sqlite3 data/dealscout.db "VACUUM INTO '/tmp/dealdigga-p106/accept.db'"
 *   DEALDIGGA_DB_PATH=/tmp/dealdigga-p106/accept.db BATCH=24 \
 *     node --import tsx scripts/enrich-acceptance.ts
 *
 * Never point this at the live data/dealscout.db (the db filename kept the
 * old name on purpose — existing installs point at it).
 */
import { eq, isNotNull, sql } from "drizzle-orm";
import { getDb, schema } from "../src/db";
import { computeCohortStats } from "../src/db/cohort";
import { bundleToNormalized, thesisToBuyBox } from "../src/db/mappers";
import { computeDealScore } from "../src/scoring";
import { processEnrichmentQueue } from "../src/connectors/sync";
import type { DealScoreResult } from "../src/lib/types";

// Same env chain as getDb: DEALDIGGA_* canonical, DEALSCOUT_* legacy fallback.
const dbPath = process.env.DEALDIGGA_DB_PATH ?? process.env.DEALSCOUT_DB_PATH ?? "";
if (!dbPath || dbPath.includes("data/dealscout.db")) {
  console.error("Refusing to run: point DEALDIGGA_DB_PATH at a temp copy, not the live db.");
  process.exit(1);
}
const BATCH = Number(process.env.BATCH ?? 24);

const db = getDb();
const thesis = db.select().from(schema.theses).where(eq(schema.theses.active, true)).all()[0];
if (!thesis) throw new Error("No active thesis in the database copy");
const buyBox = thesisToBuyBox(thesis);

function loadBundle(companyId: number) {
  const company = db.select().from(schema.companies).where(eq(schema.companies.id, companyId)).get()!;
  return {
    company,
    officers: db.select().from(schema.officers).where(eq(schema.officers.companyId, companyId)).all(),
    financials: db.select().from(schema.financials).where(eq(schema.financials.companyId, companyId)).all(),
    webSignals: db.select().from(schema.webSignals).where(eq(schema.webSignals.companyId, companyId)).all(),
    patents: db.select().from(schema.patents).where(eq(schema.patents.companyId, companyId)).all(),
    cohort: computeCohortStats(db, company),
  };
}

function scoreAll(asOf: Date): Map<number, DealScoreResult> {
  const out = new Map<number, DealScoreResult>();
  for (const c of db.select().from(schema.companies).all()) {
    out.set(c.id, computeDealScore(bundleToNormalized(loadBundle(c.id)), buyBox, asOf, thesis.updatedAt));
  }
  return out;
}

function summarize(label: string, scores: Map<number, DealScoreResult>) {
  const scoreable = [...scores.values()].filter(
    (r) => !["screened_out", "disqualified"].includes(r.status),
  );
  const dcs = scoreable.map((r) => r.dataConfidence).sort((a, b) => a - b);
  const med = dcs[Math.floor(dcs.length / 2)] ?? 0;
  const statuses = new Map<string, number>();
  for (const r of scoreable) statuses.set(r.status, (statuses.get(r.status) ?? 0) + 1);
  console.log(`\n--- ${label} ---`);
  console.log(
    `scoreable n=${scoreable.length}  DC min/median/max: ${dcs[0]?.toFixed(2)} / ${med.toFixed(2)} / ${dcs[dcs.length - 1]?.toFixed(2)}`,
  );
  console.log(`status: ${[...statuses.entries()].map(([s, n]) => `${s}=${n}`).join("  ")}`);
  console.log(`DC ≥ 0.35: ${scoreable.filter((r) => r.dataConfidence >= 0.35).length}`);
  const hist = new Map<string, number>();
  for (const r of scoreable) {
    const b = (Math.floor(r.dataConfidence * 20) / 20).toFixed(2);
    hist.set(b, (hist.get(b) ?? 0) + 1);
  }
  for (const [b, n] of [...hist.entries()].sort()) console.log(`  ${b}  ${"#".repeat(n)} ${n}`);
  return scoreable;
}

async function main() {
  const asOf = new Date();
  console.log(`Acceptance run on ${dbPath} — thesis "${thesis.name}", batch ${BATCH}`);

  // ---- BEFORE: persist a fresh baseline so the queue sees enrich rows ----
  const before = scoreAll(asOf);
  summarize("BEFORE enrichment", before);

  // The P1-05 report called out a cluster of companies pinned at DC
  // 0.31–0.34 — track exactly those ids through the wave.
  const clusterIds = [...before.entries()]
    .filter(([, r]) => r.status === "enrich" && r.dataConfidence >= 0.305 && r.dataConfidence <= 0.345)
    .map(([id]) => id);

  // Refresh the scores table on the copy so processEnrichmentQueue pulls the
  // real queue (highest-DC-first) exactly as the product pipeline would.
  for (const [companyId, r] of before) {
    const dims = Object.fromEntries(r.dimensions.map((d) => [d.id, d.score ?? null]));
    db.insert(schema.scores)
      .values({
        companyId,
        thesisId: thesis.id,
        aq: (dims.aq ?? null) as number | null,
        cp: (dims.cp ?? null) as number | null,
        so: (dims.so ?? null) as number | null,
        dc: r.dataConfidence,
        dealScore: r.dealScore ?? null,
        dealScoreRaw: r.dealScoreRaw ?? null,
        tier: r.tier ?? null,
        status: r.status,
        statusReason: r.statusReason ?? null,
        flagsJson: JSON.stringify(r.flags),
        resultJson: JSON.stringify(r),
        frameworkVersion: r.frameworkVersion,
        thesisVersion: r.thesisVersion ?? null,
        computedAt: new Date().toISOString(),
      })
      .onConflictDoUpdate({
        target: [schema.scores.companyId, schema.scores.thesisId],
        set: {
          dc: r.dataConfidence,
          status: r.status,
          statusReason: r.statusReason ?? null,
          resultJson: JSON.stringify(r),
          computedAt: new Date().toISOString(),
        },
      })
      .run();
  }

  // ---- ENRICH: drain the queue with live, polite fetches. The queue
  // self-limits (freshness guards + one-shot lookups), so we loop polite
  // batches until a round finds nothing left to fetch.
  const started = Date.now();
  const totals = { processed: 0, webscanned: 0, connectorEnriched: 0, patentsScanned: 0, patentsMatched: 0, rescored: 0 };
  const newlyRankedInQueue: { companyId: number; name: string; dealScore?: number }[] = [];
  const maxRounds = Number(process.env.ROUNDS ?? 8);
  for (let round = 1; round <= maxRounds; round++) {
    const r = await processEnrichmentQueue(db, { thesisId: thesis.id, limit: BATCH });
    totals.processed += r.processed;
    totals.webscanned += r.webscanned;
    totals.connectorEnriched += r.connectorEnriched;
    totals.patentsScanned += r.patentsScanned;
    totals.patentsMatched += r.patentsMatched;
    totals.rescored += r.rescored;
    newlyRankedInQueue.push(...r.newlyRanked);
    console.log(
      `round ${round}: processed=${r.processed} webscanned=${r.webscanned} connectorEnriched=${r.connectorEnriched} patentsScanned=${r.patentsScanned} patentsMatched=${r.patentsMatched}`,
    );
    // Stop when a round yields no new data. connectorEnriched alone is not a
    // progress signal: entries can stay formally "due" on inputs their source
    // simply doesn't publish (e.g. FR ownership flags), re-persisting the
    // same cached payload each round.
    if (r.processed === 0 || (r.webscanned + r.patentsScanned === 0 && r.newlyRanked.length === 0)) break;
  }
  console.log(`\n--- ENRICHMENT QUEUE (live, polite) ---`);
  console.log(
    `processed=${totals.processed} webscanned=${totals.webscanned} connectorEnriched=${totals.connectorEnriched} patentsScanned=${totals.patentsScanned} patentsMatched=${totals.patentsMatched} rescored=${totals.rescored} in ${((Date.now() - started) / 1000).toFixed(0)}s`,
  );
  for (const n of newlyRankedInQueue) {
    console.log(`  NEWLY RANKED: ${n.name} (company ${n.companyId}) DealScore ${n.dealScore ?? "–"}`);
  }

  // ---- AFTER ----
  const after = scoreAll(new Date());
  summarize("AFTER enrichment", after);

  // ---- movement report ----
  console.log(`\n--- MOVEMENT (enriched companies) ---`);
  const rankedNow: string[] = [];
  let dcLiftSum = 0;
  let lifted = 0;
  for (const [companyId, b] of before) {
    const a = after.get(companyId);
    if (!a) continue;
    if (a.dataConfidence !== b.dataConfidence || a.status !== b.status) {
      const c = db.select().from(schema.companies).where(eq(schema.companies.id, companyId)).get()!;
      console.log(
        `  ${c.registryKey.padEnd(16)} DC ${b.dataConfidence.toFixed(2)} → ${a.dataConfidence.toFixed(2)}  ${b.status} → ${a.status}${a.status === "ranked" ? `  (DealScore ${a.dealScore})` : ""}`,
      );
      dcLiftSum += a.dataConfidence - b.dataConfidence;
      lifted++;
      if (a.status === "ranked" && b.status !== "ranked") rankedNow.push(c.name);
    }
  }
  console.log(`\ncompanies moved: ${lifted}, mean DC lift on moved: ${(lifted ? dcLiftSum / lifted : 0).toFixed(3)}`);
  console.log(`newly ranked: ${rankedNow.length}${rankedNow.length ? " — " + rankedNow.join("; ") : ""}`);

  // ---- the P1-05 DC 0.31–0.34 cluster, company by company ----
  console.log(`\n--- 0.31–0.34 CLUSTER FATE (n=${clusterIds.length}) ---`);
  for (const id of clusterIds) {
    const b = before.get(id)!;
    const a = after.get(id);
    const c = db.select().from(schema.companies).where(eq(schema.companies.id, id)).get()!;
    console.log(
      `  ${c.registryKey.padEnd(16)} ${c.name.slice(0, 30).padEnd(30)} DC ${b.dataConfidence.toFixed(2)} → ${a?.dataConfidence.toFixed(2) ?? "?"}  ${b.status} → ${a?.status ?? "?"}${a?.status === "ranked" ? ` (DealScore ${a.dealScore})` : ""}`,
    );
  }

  // ---- per-source yield ----
  const patentCompanies = db
    .select({ n: sql<number>`count(distinct company_id)` })
    .from(schema.patents)
    .get();
  const patentRows = db.select({ n: sql<number>`count(*)` }).from(schema.patents).get();
  const websiteDiscovered = db
    .select({ n: sql<number>`count(*)` })
    .from(schema.companies)
    .where(sql`prov_json LIKE '%"ademe-rge"%'`)
    .get();
  const lookedUp = db
    .select({ n: sql<number>`count(*)` })
    .from(schema.companies)
    .where(isNotNull(schema.companies.websiteLookupAt))
    .get();
  const patentScanned = db
    .select({ n: sql<number>`count(*)` })
    .from(schema.companies)
    .where(isNotNull(schema.companies.patentsScannedAt))
    .get();
  const cohortCovered = [...after.values()].filter((r) =>
    r.factors.some((f) => f.signalId === "aq.mkt.fragmentation"),
  ).length;
  const patentFactor = [...after.values()].filter((r) =>
    r.factors.some((f) => f.signalId === "so.tech.patent_portfolio"),
  ).length;
  console.log(`\n--- PER-SOURCE YIELD ---`);
  console.log(
    `EPO LOD: ${patentScanned?.n ?? 0} companies conclusively scanned, ${patentCompanies?.n ?? 0} with ≥1 EP application (${patentRows?.n ?? 0} applications total); patent factor now computed for ${patentFactor}`,
  );
  console.log(
    `ADEME RGE (FR): ${lookedUp?.n ?? 0} lookups recorded, ${websiteDiscovered?.n ?? 0} companies gained a website/e-mail`,
  );
  console.log(`derived cohorts: aq.mkt.fragmentation computed for ${cohortCovered} companies`);

  // ---- coverage diagnosis on the still-unranked enriched set ----
  const stillEnrich = [...after.entries()].filter(([, r]) => r.status === "enrich");
  const lowCov = { aq: 0, cp: 0, so: 0 } as Record<string, number>;
  let dcOnly = 0;
  for (const [, r] of stillEnrich) {
    const lows = r.dimensions.filter((d) => d.lowCoverage);
    if (lows.length === 0) dcOnly++;
    for (const d of lows) lowCov[d.id]++;
  }
  console.log(
    `\nstill enrich: ${stillEnrich.length} — low-coverage AQ ${lowCov.aq} / CP ${lowCov.cp} / SO ${lowCov.so}; DC-floor-only ${dcOnly}`,
  );
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
