import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getDb, nowIso, schema } from "@/db";
import { partialThesisValues, type ThesisPayload } from "@/lib/thesis-payload";
import { requireSameOrigin } from "@/lib/security";

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const forbidden = requireSameOrigin(req);
  if (forbidden) return forbidden;
  const { id } = await ctx.params;
  const db = getDb();
  const existing = db.select().from(schema.theses).where(eq(schema.theses.id, Number(id))).get();
  if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const body = (await req.json().catch(() => ({}))) as ThesisPayload;
  const row = db
    .update(schema.theses)
    .set({
      ...(body.name?.trim() ? { name: body.name.trim() } : {}),
      ...partialThesisValues(body),
      updatedAt: nowIso(),
    })
    .where(eq(schema.theses.id, Number(id)))
    .returning()
    .get();
  return NextResponse.json({ thesis: row });
}

export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const forbidden = requireSameOrigin(req);
  if (forbidden) return forbidden;
  const { id } = await ctx.params;
  const db = getDb();
  db.delete(schema.theses).where(eq(schema.theses.id, Number(id))).run();
  return NextResponse.json({ ok: true });
}
