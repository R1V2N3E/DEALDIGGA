import { NextResponse } from "next/server";
import { getDb, nowIso, schema } from "@/db";
import { fullThesisValues, type ThesisPayload } from "@/lib/thesis-payload";

export async function GET() {
  const db = getDb();
  const rows = db.select().from(schema.theses).all();
  return NextResponse.json({ theses: rows });
}

export async function POST(req: Request) {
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
