import { NextResponse } from "next/server";
import { getDb, nowIso, schema } from "@/db";
import { getBundle } from "@/db/queries";
import { bundleToNormalized, thesisToBuyBox } from "@/db/mappers";
import { generateDossier } from "@/ai/features";
import { and, eq } from "drizzle-orm";
import type { DealScoreResult } from "@/lib/types";
import { requireSameOrigin } from "@/lib/security";

export const maxDuration = 120;

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const forbidden = requireSameOrigin(req);
  if (forbidden) return forbidden;
  const { id } = await ctx.params;
  const db = getDb();
  const body = (await req.json().catch(() => ({}))) as { thesisId?: number };
  const bundle = getBundle(db, Number(id));
  if (!bundle) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const nc = bundleToNormalized(bundle);
  let score: DealScoreResult | undefined;
  let buyBox;
  if (body.thesisId) {
    const thesis = db.select().from(schema.theses).where(eq(schema.theses.id, body.thesisId)).get();
    if (thesis) buyBox = thesisToBuyBox(thesis);
    const s = db
      .select()
      .from(schema.scores)
      .where(and(eq(schema.scores.companyId, Number(id)), eq(schema.scores.thesisId, body.thesisId)))
      .get();
    // Legacy-model rows (resultJson null) contribute no score context until rescored.
    if (s?.resultJson) {
      try {
        score = JSON.parse(s.resultJson) as DealScoreResult;
      } catch {
        score = undefined;
      }
    }
  }

  try {
    const doc = await generateDossier(db, nc, score, buyBox);
    const saved = db
      .insert(schema.documents)
      .values({
        companyId: Number(id),
        kind: "dossier",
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
