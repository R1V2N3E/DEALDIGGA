import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { runScanCycle, scanStatus } from "@/connectors/scheduler";
import { requireSameOrigin } from "@/lib/security";

/**
 * Scan-cycle operations endpoint (P1-07).
 * GET  — scheduler/cycle status: running state, progress, last outcome,
 *        auto-scan config, next run.
 * POST — start a full cycle (all active theses + enrichment-queue drain) in
 *        the server process. Returns 202 immediately; the cycle keeps
 *        running detached and reports through GET. 409 when one is running.
 */

export async function GET() {
  return NextResponse.json(scanStatus(getDb()));
}

export async function POST(req: Request) {
  const forbidden = requireSameOrigin(req);
  if (forbidden) return forbidden;
  const db = getDb();
  const status = scanStatus(db);
  if (status.runningSince) {
    return NextResponse.json(
      { error: "A scan cycle is already running", runningSince: status.runningSince },
      { status: 409 },
    );
  }
  // Fire-and-forget: the cycle can outlive any sane HTTP timeout (it drains
  // the enrichment queue politely). Outcome lands in the KV + audit log.
  void runScanCycle(db, { trigger: "manual" }).catch((err) => {
    console.error("[scan-cycle] manual run crashed:", err);
  });
  return NextResponse.json({ started: true }, { status: 202 });
}
