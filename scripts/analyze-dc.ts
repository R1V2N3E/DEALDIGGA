/**
 * P1-05 analysis: quantify the DataConfidence shortfall on the real company
 * universe. Runs the canonical scoring engine over every company × the active
 * thesis on a TEMP COPY of the database (set DEALDIGGA_DB_PATH) and reports:
 *  - DC / status distributions
 *  - per-factor availability and the DC weight each missing factor forfeits
 *
 * Usage:
 *   sqlite3 data/dealscout.db "VACUUM INTO '/tmp/dealdigga-analysis/db-copy.db'"
 *   DEALDIGGA_DB_PATH=/tmp/dealdigga-analysis/db-copy.db npx tsx scripts/analyze-dc.ts
 *
 * Read-only apart from drizzle migrations auto-applying to the copy.
 * Never point this at the live data/dealscout.db while the server runs.
 */
import { eq } from "drizzle-orm";
import { getDb, schema } from "../src/db";
import { bundleToNormalized, thesisToBuyBox } from "../src/db/mappers";
import { computeDealScore, PILLARS, SIGNALS } from "../src/scoring";
import type { DealScoreResult } from "../src/lib/types";

// Same env chain as getDb: DEALDIGGA_* canonical, DEALSCOUT_* legacy fallback.
const dbPath = process.env.DEALDIGGA_DB_PATH ?? process.env.DEALSCOUT_DB_PATH ?? "";
if (!dbPath || dbPath.includes("data/dealscout.db")) {
  console.error("Refusing to run: point DEALDIGGA_DB_PATH at a temp copy, not the live db.");
  process.exit(1);
}

const db = getDb();
const theses = db.select().from(schema.theses).where(eq(schema.theses.active, true)).all();
if (theses.length === 0) throw new Error("No active thesis in the database copy");
const thesis = theses[0];
const buyBox = thesisToBuyBox(thesis);
const asOf = new Date();

const companies = db.select().from(schema.companies).all();
const results: { key: string; country: string; r: DealScoreResult }[] = [];

for (const c of companies) {
  const officers = db.select().from(schema.officers).where(eq(schema.officers.companyId, c.id)).all();
  const financials = db.select().from(schema.financials).where(eq(schema.financials.companyId, c.id)).all();
  const nc = bundleToNormalized({ company: c, officers, financials });
  results.push({ key: c.registryKey, country: c.country, r: computeDealScore(nc, buyBox, asOf, thesis.updatedAt) });
}

// ---- status + DC distribution ----
const byStatus = new Map<string, number[]>();
for (const { r } of results) {
  const arr = byStatus.get(r.status) ?? [];
  arr.push(r.dataConfidence);
  byStatus.set(r.status, arr);
}
console.log(`\n=== ${results.length} companies × thesis "${thesis.name}" ===\n`);
console.log("status distribution (n, DC min/median/max):");
for (const [status, dcs] of [...byStatus.entries()].sort()) {
  const s = [...dcs].sort((a, b) => a - b);
  const med = s[Math.floor(s.length / 2)];
  console.log(
    `  ${status.padEnd(15)} n=${String(s.length).padStart(3)}  DC ${s[0].toFixed(2)} / ${med.toFixed(2)} / ${s[s.length - 1].toFixed(2)}`,
  );
}

const scoreable = results.filter((x) => !["screened_out", "disqualified"].includes(x.r.status));
console.log(`\nscoreable (not screened/gated): ${scoreable.length}`);
const hist = new Map<string, number>();
for (const { r } of scoreable) {
  const b = (Math.floor(r.dataConfidence * 20) / 20).toFixed(2);
  hist.set(b, (hist.get(b) ?? 0) + 1);
}
console.log("DC histogram (0.05 buckets):");
for (const [b, n] of [...hist.entries()].sort()) console.log(`  ${b}  ${"#".repeat(n)} ${n}`);
console.log(`DC ≥ 0.35: ${scoreable.filter((x) => x.r.dataConfidence >= 0.35).length}`);

// ---- per-factor availability + forfeited DC weight ----
// A factor's max DC contribution = dimWeight × pillarWeight × factorWeight × 1.0.
const dimW: Record<string, number> = { aq: 0.4, cp: 0.3, so: 0.3 };
const pillarW = new Map(PILLARS.map((p) => [p.id, p.weight]));
interface FactorStat {
  present: number;
  confSum: number;
  maxDc: number;
}
const stats = new Map<string, FactorStat>();
for (const s of SIGNALS) {
  stats.set(s.id, {
    present: 0,
    confSum: 0,
    maxDc: dimW[s.dimension] * (pillarW.get(s.pillar) ?? 0) * s.weight,
  });
}
for (const { r } of scoreable) {
  for (const f of r.factors) {
    const st = stats.get(f.signalId)!;
    st.present++;
    st.confSum += f.confidence;
  }
}
console.log("\nper-factor: coverage on scoreable set, mean confidence when present, DC forfeited");
console.log("(forfeit = maxDcContribution × (1 − coverage×meanConf) — what enrichment can win back)\n");
const rows = [...stats.entries()]
  .map(([id, st]) => {
    const coverage = st.present / scoreable.length;
    const meanConf = st.present > 0 ? st.confSum / st.present : 0;
    const realized = coverage * meanConf * st.maxDc;
    return { id, coverage, meanConf, maxDc: st.maxDc, forfeit: st.maxDc - realized };
  })
  .sort((a, b) => b.forfeit - a.forfeit);
for (const r of rows) {
  console.log(
    `  ${r.id.padEnd(32)} cov ${(r.coverage * 100).toFixed(0).padStart(3)}%  conf ${r.meanConf.toFixed(2)}  maxDC ${r.maxDc.toFixed(3)}  forfeited ${r.forfeit.toFixed(3)}`,
  );
}
const totalForfeit = rows.reduce((a, r) => a + r.forfeit, 0);
console.log(`\ntotal forfeited DC (mean company): ${totalForfeit.toFixed(3)} of 1.000`);

// ---- dimension coverage (LOW_COVERAGE drivers) ----
const lowCov = { aq: 0, cp: 0, so: 0 } as Record<string, number>;
for (const { r } of scoreable) {
  for (const d of r.dimensions) if (d.lowCoverage) lowCov[d.id]++;
}
console.log(`\nLOW_COVERAGE counts on scoreable set: AQ ${lowCov.aq}, CP ${lowCov.cp}, SO ${lowCov.so}`);
