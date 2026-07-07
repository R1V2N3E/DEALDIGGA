import { NextResponse } from "next/server";
import { getDb, nowIso, schema } from "@/db";
import { getBundle } from "@/db/queries";
import { bundleToNormalized } from "@/db/mappers";
import { generateLetter } from "@/ai/features";
import { requireSameOrigin } from "@/lib/security";

export const maxDuration = 120;

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const forbidden = requireSameOrigin(req);
  if (forbidden) return forbidden;
  const { id } = await ctx.params;
  const db = getDb();
  const bundle = getBundle(db, Number(id));
  if (!bundle) return NextResponse.json({ error: "Not found" }, { status: 404 });

  try {
    const doc = await generateLetter(db, bundleToNormalized(bundle));
    const saved = db
      .insert(schema.documents)
      .values({
        companyId: Number(id),
        kind: "letter",
        content: doc.content,
        provider: doc.provider,
        model: doc.model,
        createdAt: nowIso(),
      })
      .returning()
      .get();
    return NextResponse.json({ doc: saved, live: doc.live });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Generation failed" },
      { status: 500 },
    );
  }
}
