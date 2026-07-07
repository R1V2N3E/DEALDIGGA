import { NextResponse } from "next/server";
import { count } from "drizzle-orm";
import { getDb, nowIso, schema } from "@/db";
import { fullThesisValues, type ThesisPayload } from "@/lib/thesis-payload";
import { requireSameOrigin } from "@/lib/security";

export async function GET() {
  const db = getDb();
  const rows = db.select().from(schema.theses).all();
  // Companies scored under each thesis — the honest N for the ux charter
  // §1.2 re-score-impact and delete confirmations.
  const counts = db
    .select({ thesisId: schema.scores.thesisId, n: count() })
    .from(schema.scores)
    .groupBy(schema.scores.thesisId)
    .all();
  const byThesis = new Map(counts.map((c) => [c.thesisId, c.n]));
  return NextResponse.json({
    theses: rows.map((t) => ({ ...t, scoreCount: byThesis.get(t.id) ?? 0 })),
  });
}

export async function POST(req: Request) {
  const forbidden = requireSameOrigin(req);
  if (forbidden) return forbidden;
  const db = getDb();
  const body = (await req.json().catch(() => ({}))) as ThesisPayload;
  if (!body.name?.trim()) {
    return NextResponse.json({ error: "name is required" }, { status: 400 });
  }
  const row = db
    .insert(schema.theses)
    .values({
      name: body.name.trim(),
      ...fullThesisValues(body),
      createdAt: nowIso(),
      updatedAt: nowIso(),
    })
    .returning()
    .get();
  return NextResponse.json({ thesis: row }, { status: 201 });
}
