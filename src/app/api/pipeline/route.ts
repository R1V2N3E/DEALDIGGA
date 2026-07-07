import { NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { getDb, nowIso, schema } from "@/db";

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
  const db = getDb();
  const body = (await req.json().catch(() => ({}))) as {
    companyId?: number;
    thesisId?: number;
    stage?: string;
  };
  if (!body.companyId) {
    return NextResponse.json({ error: "companyId is required" }, { status: 400 });
  }
  const existing = db
    .select()
    .from(schema.pipelineItems)
    .where(eq(schema.pipelineItems.companyId, body.companyId))
    .get();
  if (existing) return NextResponse.json({ item: existing });
  const row = db
    .insert(schema.pipelineItems)
    .values({
      companyId: body.companyId,
      thesisId: body.thesisId,
      stage: body.stage ?? "identified",
      createdAt: nowIso(),
      updatedAt: nowIso(),
    })
    .returning()
    .get();
  return NextResponse.json({ item: row }, { status: 201 });
}
