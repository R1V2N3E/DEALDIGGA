import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { executeConfirmedAction, rejectProposedAction } from "@/ai/agent";
import { requireSameOrigin } from "@/lib/security";

/**
 * Proposal resolution (R-09 confirmation cards → R-08 gateway).
 * POST /api/assistant/actions {runId, proposalId, decision, reason?}
 * - decision "confirm" → executeConfirmedAction: the ONLY path that runs an
 *   agent-proposed ACT tool, after this explicit human confirmation
 *   (R-02 matrix; audit-logged by the runtime).
 * - decision "reject" → rejectProposedAction.
 */

export const maxDuration = 300;

export async function POST(req: Request) {
  const forbidden = requireSameOrigin(req);
  if (forbidden) return forbidden;
  const body = (await req.json().catch(() => ({}))) as {
    runId?: unknown;
    proposalId?: unknown;
    decision?: unknown;
    reason?: unknown;
  };
  const runId = typeof body.runId === "number" && Number.isInteger(body.runId) ? body.runId : null;
  const proposalId = typeof body.proposalId === "string" ? body.proposalId : null;
  const decision = body.decision === "confirm" || body.decision === "reject" ? body.decision : null;
  const reason = typeof body.reason === "string" ? body.reason.trim() || undefined : undefined;
  if (runId === null || !proposalId || !decision) {
    return NextResponse.json(
      { error: "runId, proposalId and decision (confirm|reject) are required" },
      { status: 400 },
    );
  }

  const db = getDb();
  const result =
    decision === "confirm"
      ? await executeConfirmedAction(db, { runId, proposalId, reason })
      : rejectProposedAction(db, { runId, proposalId });

  if (result.ok) {
    return NextResponse.json({ ok: true, proposal: result.proposal, result: result.result });
  }
  const status = /^No (agent run|proposal)/.test(result.error)
    ? 404
    : /already/.test(result.error)
      ? 409
      : /requires a reason/.test(result.error)
        ? 400
        : 500;
  return NextResponse.json(
    { ok: false, error: result.error, proposal: result.proposal },
    { status },
  );
}
