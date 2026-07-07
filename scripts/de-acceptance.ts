/**
 * P3-02b acceptance run: priority backfill of GLEIF-only German stub
 * companies from the Handelsregister common register portal, on a TEMP COPY
 * of the database.
 *
 * Live network use is the point, and it is existentially polite: every portal
 * request goes through the 72s host throttle + the connector's rolling-hour
 * budget (40/h, ToS cap 60/h) + full-flow serialization. A LIMIT of 5 stubs
 * costs ≈22 requests ≈ 26 minutes wall-clock.
 *
 * Usage:
 *   mkdir -p /tmp/dealdigga-p302b
 *   sqlite3 data/dealscout.db "VACUUM INTO '/tmp/dealdigga-p302b/accept.db'"
 *   DEALDIGGA_DB_PATH=/tmp/dealdigga-p302b/accept.db LIMIT=5 \
 *     node --import tsx scripts/de-acceptance.ts
 *
 * Never point this at the live data/dealscout.db (the db filename kept the
 * old name on purpose — existing installs point at it).
 *
 * CAUTION — single portal client at a time: the rolling-hour budget lives in
 * process memory. Never run this while a DealDigga server (or another CLI)
 * is scanning with the de-handelsregister source enabled, and keep the sum
 * of back-to-back runs within any 60 minutes under ~40 requests.
 */
import { eq } from "drizzle-orm";
import { getDb, schema } from "../src/db";
import { computeCohortStats } from "../src/db/cohort";
import { bundleToNormalized, thesisToBuyBox } from "../src/db/mappers";
import { computeDealScore } from "../src/scoring";
import {
  backfillGermanStubs,
  budgetUsed,
  findGermanGleifStubs,
  MAX_REQUESTS_PER_WINDOW,
} from "../src/connectors/de-handelsregister";
import type { DealScoreResult } from "../src/lib/types";

// Same env chain as getDb: DEALDIGGA_* canonical, DEALSCOUT_* legacy fallback.
const dbPath = process.env.DEALDIGGA_DB_PATH ?? process.env.DEALSCOUT_DB_PATH ?? "";
if (!dbPath || dbPath.includes("data/dealscout.db")) {
  console.error("Refusing to run: point DEALDIGGA_DB_PATH at a temp copy, not the live db.");
  process.exit(1);
}
const LIMIT = Number(process.env.LIMIT ?? 5);

const db = getDb();
const thesis = db.select().from(schema.theses).where(eq(schema.theses.active, true)).all()[0];
if (!thesis) throw new Error("No active thesis in the database copy");
const buyBox = thesisToBuyBox(thesis);

function scoreOne(companyId: number, asOf: Date): DealScoreResult {
  const company = db.select().from(schema.companies).where(eq(schema.companies.id, companyId)).get()!;
  const bundle = {
    company,
    officers: db.select().from(schema.officers).where(eq(schema.officers.companyId, companyId)).all(),
    financials: db.select().from(schema.financials).where(eq(schema.financials.companyId, companyId)).all(),
    webSignals: db.select().from(schema.webSignals).where(eq(schema.webSignals.companyId, companyId)).all(),
    patents: db.select().from(schema.patents).where(eq(schema.patents.companyId, companyId)).all(),
    cohort: computeCohortStats(db, company),
  };
  return computeDealScore(bundleToNormalized(bundle), buyBox, asOf, thesis.updatedAt);
}

async function main() {
  const asOf = new Date();
  const stubs = findGermanGleifStubs(db);
  console.log(
    `P3-02b acceptance on ${dbPath} — ${stubs.length} German GLEIF-only stubs, attempting first ${Math.min(LIMIT, stubs.length)}`,
  );

  // ---- BEFORE: capture baseline for the whole candidate pool ----
  const before = new Map<number, DealScoreResult>();
  for (const s of stubs) before.set(s.id, scoreOne(s.id, asOf));
  const dcs = [...before.values()].map((r) => r.dataConfidence);
  console.log(
    `baseline DC over stubs: min ${Math.min(...dcs).toFixed(2)} / max ${Math.max(...dcs).toFixed(2)}`,
  );

  // ---- BACKFILL: live, polite, serialized ----
  const started = Date.now();
  const report = await backfillGermanStubs(db, { limit: LIMIT });
  const mins = ((Date.now() - started) / 60000).toFixed(1);
  console.log(
    `\n--- BACKFILL (live) --- attempted ${report.attempted}/${report.candidates} candidates in ${mins} min, portal budget used ${budgetUsed()}/${MAX_REQUESTS_PER_WINDOW}`,
  );
  if (report.budgetExhausted) console.log("NOTE: run stopped early on the hourly budget");
  for (const w of report.warnings) console.log(`  warning: ${w}`);

  // ---- AFTER: rescore touched companies, report movement ----
  console.log(`\n--- MATCHED / BACKFILLED (${report.matched.length}) ---`);
  const after = new Date();
  for (const m of report.matched) {
    const b = before.get(m.companyId);
    const a = scoreOne(m.companyId, after);
    const officers = db
      .select()
      .from(schema.officers)
      .where(eq(schema.officers.companyId, m.companyId))
      .all();
    const withBirthYear = officers.filter((o) => o.birthYear != null).length;
    const company = db.select().from(schema.companies).where(eq(schema.companies.id, m.companyId)).get()!;
    const prov = JSON.parse(company.provJson ?? "{}") as Record<string, { source?: string }>;
    const deFields = Object.entries(prov).filter(([, p]) => p?.source === "de-handelsregister").map(([k]) => k);
    console.log(
      `  ${m.name}\n    key ${m.fromKey} -> ${m.toKey}\n    officers ${m.officers} (${withBirthYear} with birth year)  status=${company.status ?? "?"}  incorporated=${company.incorporated ?? "–"}  legalForm=${company.legalForm ?? "–"}\n    DC ${b?.dataConfidence.toFixed(2) ?? "?"} -> ${a.dataConfidence.toFixed(2)}  status ${b?.status ?? "?"} -> ${a.status}${a.status === "ranked" ? ` (DealScore ${a.dealScore})` : ""}\n    de-handelsregister provenance on: ${deFields.join(", ") || "(none)"}`,
    );
    const fin = db.select().from(schema.financials).where(eq(schema.financials.companyId, m.companyId)).all();
    if (fin.length > 0) console.log(`    UNEXPECTED: financial rows present (${fin.length}) — memo says none`);
  }

  console.log(`\n--- SKIPPED / REFUSED (${report.skipped.length}) ---`);
  for (const s of report.skipped) console.log(`  ${s.name} (${s.registryKey}): ${s.reason}`);

  // ---- estimation-ladder + honesty spot check on one enriched company ----
  const first = report.matched[0];
  if (first) {
    const a = scoreOne(first.companyId, after);
    const finFactors = a.factors.filter((f) => f.signalId.startsWith("aq.fin."));
    console.log(`\n--- ESTIMATION-LADDER CHECK (${first.name}) ---`);
    if (finFactors.length === 0) {
      console.log("  no aq.fin.* factors computed (no financials, no headcount estimate input) — honest absence");
    }
    for (const f of finFactors) {
      console.log(`  ${f.signalId}: value=${JSON.stringify(f.value)} (inputs: ${Object.keys(f.inputs).join(", ")})`);
    }
    const missing = a.dimensions.flatMap((d) => (d.lowCoverage ? [d.id] : []));
    console.log(`  low-coverage dimensions: ${missing.join(", ") || "none"}`);
  }
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
