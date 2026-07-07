/**
 * Server boot hook (Next instrumentation file convention): starts the
 * in-process auto-scan scheduler (P1-07). Node runtime only — the scheduler
 * touches SQLite via better-sqlite3.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startScanScheduler } = await import("./connectors/scheduler");
    startScanScheduler();
  }
}
