/**
 * `npm run scan` — manual/cron entry point for a full scan cycle
 * (every active thesis + enrichment-queue drain), P1-07.
 *
 * Prefers the RUNNING server (POST /api/scan/cycle) so all registry traffic
 * shares one process's politeness throttles; falls back to an in-process
 * cycle when no server is up (cron on a stopped machine). Either way the
 * cross-process settings-KV lease guarantees no overlapping cycles.
 *
 * Env: PORT (server port, default 3100), DEALDIGGA_DB_PATH (fallback mode;
 * legacy DEALSCOUT_DB_PATH still honored).
 */

const PORT = process.env.PORT ?? "3100";
const BASE = `http://127.0.0.1:${PORT}`;
const POLL_MS = 10_000;

interface Status {
  runningSince: string | null;
  progress: { phase: string; queueBatches: number; queueProcessed: number } | null;
  lastCycle: { startedAt: string; ok: boolean; error?: string; durationMs: number; totals: Record<string, number> } | null;
  nextRunAt: string | null;
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

function printSummary(cycle: NonNullable<Status["lastCycle"]>) {
  const t = cycle.totals;
  console.log(
    `[scan] ${cycle.ok ? "done" : "FAILED"} in ${Math.round(cycle.durationMs / 1000)}s — ` +
      `found ${t.found}, created ${t.created}, enriched ${t.enriched}, ` +
      `queue processed ${t.queueProcessed} (${t.queueBatches} batches, ${t.webscanned} webscans), ` +
      `newly ranked ${t.newlyRanked}${cycle.error ? ` — error: ${cycle.error}` : ""}`,
  );
}

async function viaServer(): Promise<boolean> {
  let status: Status;
  try {
    status = (await (await fetch(`${BASE}/api/scan/cycle`)).json()) as Status;
  } catch {
    return false; // no server — fall back to in-process
  }

  if (status.runningSince) {
    console.log(`[scan] a cycle is already running (since ${status.runningSince}) — waiting for it`);
  } else {
    const res = await fetch(`${BASE}/api/scan/cycle`, { method: "POST" });
    if (res.status !== 202) {
      const body = await res.text();
      if (res.status !== 409) throw new Error(`server refused: HTTP ${res.status} ${body}`);
      console.log("[scan] a cycle started concurrently — waiting for it");
    } else {
      console.log(`[scan] cycle started on the running server (${BASE})`);
    }
  }

  const startPoll = Date.now();
  for (;;) {
    await sleep(POLL_MS);
    const s = (await (await fetch(`${BASE}/api/scan/cycle`)).json()) as Status;
    if (!s.runningSince) {
      if (s.lastCycle) printSummary(s.lastCycle);
      if (s.nextRunAt) console.log(`[scan] next auto-scan: ${s.nextRunAt}`);
      return true;
    }
    const p = s.progress;
    const mins = Math.round((Date.now() - startPoll) / 60_000);
    console.log(
      `[scan] running ${mins}m — ${p ? `${p.phase}, ${p.queueProcessed} queue companies in ${p.queueBatches} batches` : "in progress"}`,
    );
  }
}

async function inProcess(): Promise<void> {
  console.log("[scan] no server on", BASE, "— running the cycle in-process");
  const { getDb } = await import("../src/db");
  const { runScanCycle } = await import("../src/connectors/scheduler");
  const outcome = await runScanCycle(getDb(), { trigger: "cli" });
  if ("skipped" in outcome && outcome.skipped) {
    console.log(`[scan] skipped: ${outcome.reason}`);
    process.exitCode = outcome.reason === "already-running" ? 1 : 0;
    return;
  }
  printSummary(outcome as Parameters<typeof printSummary>[0]);
  if (!(outcome as { ok: boolean }).ok) process.exitCode = 1;
}

(async () => {
  if (!(await viaServer())) await inProcess();
})().catch((err) => {
  console.error("[scan] failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
