import { desc, eq } from "drizzle-orm";
import { nowIso, schema, type DB } from "@/db";
import { logAudit } from "@/db/audit";
import { aiMaySendConfidential } from "../providers";
import { getAgentTool, parseAgentToolArgs } from "./tools";
import type {
  AgentActionResult,
  AgentActTool,
  AgentRunRecord,
  AgentToolContext,
  AgentTranscriptEntry,
  ProposedAction,
} from "./types";

/**
 * agent_runs persistence + the confirmed-action entry point (R-08).
 * The agent loop writes runs; the UI reads history via listAgentRuns /
 * getAgentRun and resolves proposals via executeConfirmedAction /
 * rejectProposedAction.
 */

type AgentRunRow = typeof schema.agentRuns.$inferSelect;

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function toRecord(row: AgentRunRow): AgentRunRecord {
  return {
    id: row.id,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    status: row.status as AgentRunRecord["status"],
    question: row.question,
    provider: row.provider,
    model: row.model,
    live: row.live,
    transcript: parseJson<AgentTranscriptEntry[]>(row.transcriptJson, []),
    proposals: parseJson<ProposedAction[]>(row.proposalsJson, []),
    error: row.error,
  };
}

export function createAgentRun(
  db: DB,
  fields: { question: string; provider: string; model: string | null; live: boolean },
): number {
  return db
    .insert(schema.agentRuns)
    .values({
      startedAt: nowIso(),
      status: "running",
      question: fields.question,
      provider: fields.provider,
      model: fields.model,
      live: fields.live,
    })
    .returning({ id: schema.agentRuns.id })
    .get().id;
}

export function updateAgentRun(
  db: DB,
  runId: number,
  fields: Partial<{
    status: "running" | "done" | "error";
    finishedAt: string;
    inputHash: string;
    transcript: AgentTranscriptEntry[];
    proposals: ProposedAction[];
    error: string;
  }>,
): void {
  db.update(schema.agentRuns)
    .set({
      ...(fields.status ? { status: fields.status } : {}),
      ...(fields.finishedAt ? { finishedAt: fields.finishedAt } : {}),
      ...(fields.inputHash ? { inputHash: fields.inputHash } : {}),
      ...(fields.transcript ? { transcriptJson: JSON.stringify(fields.transcript) } : {}),
      ...(fields.proposals ? { proposalsJson: JSON.stringify(fields.proposals) } : {}),
      ...(fields.error !== undefined ? { error: fields.error } : {}),
    })
    .where(eq(schema.agentRuns.id, runId))
    .run();
}

export function listAgentRuns(db: DB, limit = 20): AgentRunRecord[] {
  return db
    .select()
    .from(schema.agentRuns)
    .orderBy(desc(schema.agentRuns.id))
    .limit(Math.min(Math.max(1, limit), 100))
    .all()
    .map(toRecord);
}

export function getAgentRun(db: DB, runId: number): AgentRunRecord | undefined {
  const row = db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, runId)).get();
  return row ? toRecord(row) : undefined;
}

// ------------------------------------------------- confirmed-action gateway

export type ConfirmActionResult =
  | { ok: true; proposal: ProposedAction; result: AgentActionResult }
  | { ok: false; error: string; proposal?: ProposedAction };

function saveProposal(db: DB, runId: number, proposals: ProposedAction[]): void {
  updateAgentRun(db, runId, { proposals });
}

/**
 * Execute one agent-proposed ACT tool after explicit human confirmation
 * (R-02 confirmation matrix — this is the ONLY code path that runs an ACT
 * tool's execute()). `reason` satisfies confirm-with-reason proposals.
 * Audit-logged per security charter §7.1; the human confirmation is the
 * trigger, so the actor is the local operator, never "the agent".
 */
export async function executeConfirmedAction(
  db: DB,
  params: { runId: number; proposalId: string; reason?: string },
): Promise<ConfirmActionResult> {
  const run = getAgentRun(db, params.runId);
  if (!run) return { ok: false, error: `No agent run ${params.runId}` };
  const proposals = run.proposals;
  const proposal = proposals.find((p) => p.id === params.proposalId);
  if (!proposal) return { ok: false, error: `No proposal ${params.proposalId} on run ${params.runId}` };
  if (proposal.status !== "proposed") {
    return { ok: false, error: `Proposal is already ${proposal.status}`, proposal };
  }
  if (proposal.requiresReason && !params.reason?.trim() && !(typeof proposal.args.reason === "string" && proposal.args.reason.trim())) {
    return { ok: false, error: "This action requires a reason", proposal };
  }
  const tool = getAgentTool(proposal.tool);
  if (!tool || tool.kind !== "act") {
    return { ok: false, error: `Unknown action tool ${proposal.tool}`, proposal };
  }
  const parsed = parseAgentToolArgs(tool, proposal.args);
  if (!parsed.ok) return { ok: false, error: parsed.error, proposal };

  // Executed locally on the operator's confirmation — egress is not in play.
  const ctx: AgentToolContext = { db, egressAllowed: aiMaySendConfidential(db), now: new Date() };
  try {
    const result = await (tool as AgentActTool<unknown>).execute(ctx, parsed.args, { reason: params.reason });
    proposal.status = "executed";
    proposal.resolvedAt = nowIso();
    proposal.result = result;
    saveProposal(db, params.runId, proposals);
    logAudit(db, "agent_action_executed", `${proposal.tool}#run${params.runId}/${proposal.id}`, {
      tool: proposal.tool,
      args: proposal.args,
      summary: result.summary,
    });
    return { ok: true, proposal, result };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    proposal.status = "failed";
    proposal.resolvedAt = nowIso();
    proposal.error = message;
    saveProposal(db, params.runId, proposals);
    return { ok: false, error: message, proposal };
  }
}

/** Mark a proposal rejected (the confirmation card's "cancel"). */
export function rejectProposedAction(
  db: DB,
  params: { runId: number; proposalId: string },
): ConfirmActionResult {
  const run = getAgentRun(db, params.runId);
  if (!run) return { ok: false, error: `No agent run ${params.runId}` };
  const proposals = run.proposals;
  const proposal = proposals.find((p) => p.id === params.proposalId);
  if (!proposal) return { ok: false, error: `No proposal ${params.proposalId} on run ${params.runId}` };
  if (proposal.status !== "proposed") {
    return { ok: false, error: `Proposal is already ${proposal.status}`, proposal };
  }
  proposal.status = "rejected";
  proposal.resolvedAt = nowIso();
  saveProposal(db, params.runId, proposals);
  return { ok: true, proposal, result: { summary: `Rejected: ${proposal.summary}` } };
}
