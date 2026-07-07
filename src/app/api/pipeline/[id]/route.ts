import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getDb, nowIso, schema } from "@/db";
import { PIPELINE_STAGES } from "@/db/schema";
import { requireSameOrigin } from "@/lib/security";

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const forbidden = requireSameOrigin(req);
  if (forbidden) return forbidden;
  const { id } = await ctx.params;
  const db = getDb();
  const body = (await req.json().catch(() => ({}))) as {
    stage?: string;
    notes?: string;
    valuationJson?: string | null;
  };
  if (body.stage && !(PIPELINE_STAGES as readonly string[]).includes(body.stage)) {
    return NextResponse.json({ error: `Invalid stage: ${body.stage}` }, { status: 400 });
  }
  const row = db
    .update(schema.pipelineItems)
    .set({
      ...(body.stage ? { stage: body.stage } : {}),
      ...(body.notes !== undefined ? { notes: body.notes } : {}),
      ...(body.valuationJson !== undefined ? { valuationJson: body.valuationJson } : {}),
      updatedAt: nowIso(),
    })
    .where(eq(schema.pipelineItems.id, Number(id)))
    .returning()
    .get();
  if (!row) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ item: row });
}

export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const forbidden = requireSameOrigin(req);
  if (forbidden) return forbidden;
  const { id } = await ctx.params;
  const db = getDb();
  db.delete(schema.pipelineItems).where(eq(schema.pipelineItems.id, Number(id))).run();
  return NextResponse.json({ ok: true });
}
