/**
 * P3-02c live spot-check: backfill a handful of German GLEIF-only stubs from
 * the register portal (polite, budgeted), then pull filed financials for the
 * resulting DE:… companies from OpenRegister, rescore, and report honestly
 * which companies got filed figures and which stay on the estimation ladder.
 *
 * Runs against the LIVE database by design (this is a production enrichment
 * pass, not an experiment) — STOP the 3100 server first: the portal budget
 * lives in process memory and the db wants a single writer.
 *
 * Usage:
 *   node --env-file=.env.local --import tsx scripts/openregister-spotcheck.ts
 *   LIMIT=3 SKIP_BACKFILL=1 … to control the portal-backfill phase.
 *
 * Politeness: portal requests ride the 72s host throttle + 40/h budget;
 * OpenRegister calls ride the 1 req/s politeFetch default and cost ~11
 * credits per company. Never prints API keys.
 */
import { eq, like } from "drizzle-orm";
import { getDb, schema } from "../src/db";
import { computeCohortStats } from "../src/db/cohort";
import { bundleToNormalized, thesisToBuyBox } from "../src/db/mappers";
import { computeDealScore } from "../src/scoring";
import {
  backfillGermanStubs,
  budgetUsed,
  MAX_REQUESTS_PER_WINDOW,
} from "../src/connectors/de-handelsregister";
import {
  openRegisterEnabled,
  openRegisterLookupDue,
  openRegisterStep,
} from "../src/connectors/openregister";
import type { DealScoreResult } from "../src/lib/types";

const LIMIT = Number(process.env.LIMIT ?? 3);
const SKIP_BACKFILL = process.env.SKIP_BACKFILL === "1";

const db = getDb();
const thesis = db.select().from(schema.theses).where(eq(schema.theses.active, true)).all()[0];
if (!thesis) throw new Error("No active thesis");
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
  if (!openRegisterEnabled()) {
    console.error("OPENREGISTER_API_KEY is not set in the environment — aborting.");
    process.exit(1);
  }

  // ---- phase 1: portal backfill (LEI: stub -> DE: register entry) ----
  if (!SKIP_BACKFILL) {
    console.log(`[1/3] portal backfill of up to ${LIMIT} German stubs (72s throttle — be patient)…`);
    const started = Date.now();
    const report = await backfillGermanStubs(db, { limit: LIMIT });
    const mins = ((Date.now() - started) / 60000).toFixed(1);
    console.log(
      `  attempted ${report.attempted}, matched ${report.matched.length} in ${mins} min, portal budget ${budgetUsed()}/${MAX_REQUESTS_PER_WINDOW}`,
    );
    for (const m of report.matched) console.log(`  matched: ${m.name} ${m.fromKey} -> ${m.toKey} (${m.officers} officers)`);
    for (const s of report.skipped) console.log(`  skipped: ${s.name}: ${s.reason}`);
    for (const w of report.warnings) console.log(`  warning: ${w}`);
  } else {
    console.log("[1/3] backfill skipped (SKIP_BACKFILL=1)");
  }

  // ---- phase 2: OpenRegister financials for every DE:… company ----
  const deRows = db
    .select()
    .from(schema.companies)
    .where(like(schema.companies.registryKey, "DE:%"))
    .all();
  console.log(`\n[2/3] OpenRegister financials for ${deRows.length} DE-keyed companies…`);
  const outcomes: { name: string; key: string; got: boolean; years: string; note: string }[] = [];
  for (const row of deRows) {
    const finCountBefore = db
      .select()
      .from(schema.financials)
      .where(eq(schema.financials.companyId, row.id))
      .all().length;
    if (!openRegisterLookupDue(row, finCountBefore)) {
      outcomes.push({ name: row.name, key: row.registryKey, got: finCountBefore > 0, years: "", note: "lookup not due (fresh marker or data present)" });
      continue;
    }
    const got = await openRegisterStep(db, row);
    const fins = db.select().from(schema.financials).where(eq(schema.financials.companyId, row.id)).all();
    const after = db.select().from(schema.companies).where(eq(schema.companies.id, row.id)).get()!;
    const marker = (JSON.parse(after.provJson) as Record<string, { ref?: string }>).financialsLookup?.ref ?? "(no marker — provider error, will retry)";
    outcomes.push({
      name: row.name,
      key: row.registryKey,
      got,
      years: fins.map((f) => `${f.year}${f.netIncome != null ? " NI✓" : ""}${f.revenue != null ? " Rev✓" : ""}`).join(", "),
      note: marker,
    });
  }
  for (const o of outcomes) {
    console.log(`  ${o.got ? "FILED " : "ESTIM."} ${o.name} (${o.key})${o.years ? ` — years: ${o.years}` : ""}\n         ${o.note}`);
  }

  // ---- phase 3: rescore the touched companies ----
  console.log(`\n[3/3] rescore against thesis "${thesis.name}"…`);
  const asOf = new Date();
  for (const row of deRows) {
    const r = scoreOne(row.id, asOf);
    const dims = Object.fromEntries(r.dimensions.map((d) => [d.id, d.score]));
    const finFactors = r.factors.filter((f) => f.signalId.startsWith("aq.fin."));
    const estimated = finFactors.filter((f) => f.estimated).map((f) => f.signalId);
    const filed = finFactors.filter((f) => !f.estimated).map((f) => f.signalId);
    // Persist the rescore so the live UI shows it without waiting for a scan.
    db.insert(schema.scores)
      .values({
        companyId: row.id,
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
          fit: null,
          sellability: null,
          confidence: null,
          composite: null,
          signalsJson: null,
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
        },
      })
      .run();
    console.log(
      `  ${row.name}: DC ${r.dataConfidence.toFixed(2)}, status ${r.status}${r.dealScore != null ? `, DealScore ${r.dealScore}` : ""}\n    aq.fin filed: ${filed.join(", ") || "(none)"}\n    aq.fin estimated: ${estimated.join(", ") || "(none)"}`,
    );
  }
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);
