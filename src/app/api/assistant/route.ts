import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { agentToolSpecs, listAgentRuns } from "@/ai/agent";
import { aiMaySendConfidential, aiStatus } from "@/ai/providers";
import { requireSameOrigin } from "@/lib/security";
import { agentEventStream } from "./stream";

/**
 * Assistant panel API (roadmap R-09) over the R-08 agent runtime.
 *
 * GET  /api/assistant → panel bootstrap: recent run history (light rows,
 *      no transcripts), the tool catalog for generic step labeling, and the
 *      AI provider status incl. the §6.3 confidential-egress state.
 * POST /api/assistant {question, maxSteps?} → runs the agent and streams
 *      its AgentEvents as ndjson (one JSON event per line). The client
 *      aborts by dropping the connection; the run history keeps the
 *      interrupted run as "running".
 */

export const maxDuration = 300;

export async function GET(req: Request) {
  const db = getDb();
  const rawLimit = new URL(req.url).searchParams.get("limit");
  const limit = rawLimit && /^\d+$/.test(rawLimit) ? Number(rawLimit) : 20;
  const runs = listAgentRuns(db, limit).map((r) => ({
    id: r.id,
    startedAt: r.startedAt,
    finishedAt: r.finishedAt,
    status: r.status,
    question: r.question,
    provider: r.provider,
    model: r.model,
    live: r.live,
  }));
  return NextResponse.json({
    runs,
    tools: agentToolSpecs().map((t) => ({ name: t.name, description: t.description })),
    ai: aiStatus(db),
    sendConfidential: aiMaySendConfidential(db),
  });
}

export async function POST(req: Request) {
  const forbidden = requireSameOrigin(req);
  if (forbidden) return forbidden;
  const body = (await req.json().catch(() => ({}))) as {
    question?: unknown;
    maxSteps?: unknown;
  };
  const question = typeof body.question === "string" ? body.question.trim() : "";
  if (!question) {
    return NextResponse.json({ error: "question is required" }, { status: 400 });
  }
  if (question.length > 8000) {
    return NextResponse.json({ error: "question is too long" }, { status: 400 });
  }
  const maxSteps =
    typeof body.maxSteps === "number" && Number.isInteger(body.maxSteps)
      ? Math.min(10, Math.max(1, body.maxSteps))
      : undefined;

  const stream = agentEventStream(getDb(), { question, maxSteps });
  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
      // Disable proxy buffering so events reach the panel as they happen.
      "X-Accel-Buffering": "no",
    },
  });
}
