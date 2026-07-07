import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { getAgentRun } from "@/ai/agent";

/**
 * One agent run with its full transcript + proposals — the panel's history
 * replay (R-09). Read-only.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!/^\d+$/.test(id)) {
    return NextResponse.json({ error: "invalid run id" }, { status: 400 });
  }
  const run = getAgentRun(getDb(), Number(id));
  if (!run) return NextResponse.json({ error: `No agent run ${id}` }, { status: 404 });
  return NextResponse.json({ run });
}
