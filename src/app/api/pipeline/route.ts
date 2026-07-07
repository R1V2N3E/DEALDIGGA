import { NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { getDb, nowIso, schema } from "@/db";
import { requireSameOrigin } from "@/lib/security";

export async function GET() {
  const db = getDb();
  const rows = db
    .select({
      id: schema.pipelineItems.id,
      companyId: schema.pipelineItems.companyId,
      thesisId: schema.pipelineItems.thesisId,
      stage: schema.pipelineItems.stage,
      notes: schema.pipelineItems.notes,
      position: schema.pipelineItems.position,
      valuationJson: schema.pipelineItems.valuationJson,
      createdAt: schema.pipelineItems.createdAt,
      updatedAt: schema.pipelineItems.updatedAt,
      companyName: schema.companies.name,
      country: schema.companies.country,
      city: schema.companies.city,
      industryLabel: schema.companies.industryLabel,
      employeesCount: schema.companies.employeesCount,
    })
    .from(schema.pipelineItems)
    .innerJoin(schema.companies, eq(schema.pipelineItems.companyId, schema.companies.id))
    .orderBy(desc(schema.pipelineItems.updatedAt))
    .all();
  return NextResponse.json({ items: rows });
}

export async function POST(req: Request) {
  const forbidden = requireSameOrigin(req);
  if (forbidden) return forbidden;
  const db = getDb();
  const body = (await req.json().catch(() => ({}))) as {
    companyId?: number;
    /** Bulk form (screener S8): idempotent multi-add, existing rows skipped. */
    companyIds?: number[];
    thesisId?: number;
    stage?: string;
  };
  const ids = [
    ...new Set(
      [
        ...(typeof body.companyId === "number" ? [body.companyId] : []),
        ...(Array.isArray(body.companyIds)
          ? body.companyIds.filter((n): n is number => typeof n === "number" && Number.isInteger(n))
          : []),
      ],
    ),
  ];
  if (ids.length === 0) {
    return NextResponse.json({ error: "companyId is required" }, { status: 400 });
  }
  if (ids.length === 1) {
    const existing = db
      .select()
      .from(schema.pipelineItems)
      .where(eq(schema.pipelineItems.companyId, ids[0]))
      .get();
    if (existing) return NextResponse.json({ item: existing });
    const row = db
      .insert(schema.pipelineItems)
      .values({
        companyId: ids[0],
        thesisId: body.thesisId,
        stage: body.stage ?? "identified",
        createdAt: nowIso(),
        updatedAt: nowIso(),
      })
      .returning()
      .get();
    return NextResponse.json({ item: row }, { status: 201 });
  }
  let added = 0;
  for (const companyId of ids) {
    const res = db
      .insert(schema.pipelineItems)
      .values({
        companyId,
        thesisId: body.thesisId,
        stage: body.stage ?? "identified",
        createdAt: nowIso(),
        updatedAt: nowIso(),
      })
      .onConflictDoNothing({ target: schema.pipelineItems.companyId })
      .run();
    added += res.changes;
  }
  return NextResponse.json({ added, skipped: ids.length - added }, { status: 201 });
}
