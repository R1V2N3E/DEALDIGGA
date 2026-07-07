import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/db";

/**
 * Read-only document lookup (R-10): lets the chat surface render a
 * dossier/letter typeset in place after its generating proposal executed
 * (the proposal result carries only the documentId). Loopback-bound app,
 * read-only — same exposure as the company profile that shows the same
 * document.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!/^\d+$/.test(id)) {
    return NextResponse.json({ error: "invalid document id" }, { status: 400 });
  }
  const doc = getDb()
    .select()
    .from(schema.documents)
    .where(eq(schema.documents.id, Number(id)))
    .get();
  if (!doc) return NextResponse.json({ error: "document not found" }, { status: 404 });
  return NextResponse.json({ document: doc });
}
