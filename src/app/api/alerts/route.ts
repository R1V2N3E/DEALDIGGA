import { NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { requireSameOrigin } from "@/lib/security";

export async function GET() {
  const db = getDb();
  const rows = db.select().from(schema.alerts).orderBy(desc(schema.alerts.createdAt)).limit(200).all();
  return NextResponse.json({ alerts: rows });
}

/** Mark alerts read: {ids: number[]} or {all: true}. */
export async function POST(req: Request) {
  const forbidden = requireSameOrigin(req);
  if (forbidden) return forbidden;
  const db = getDb();
  const body = (await req.json().catch(() => ({}))) as { ids?: number[]; all?: boolean };
  if (body.all) {
    db.update(schema.alerts).set({ read: true }).run();
  } else {
    for (const id of body.ids ?? []) {
      db.update(schema.alerts).set({ read: true }).where(eq(schema.alerts.id, id)).run();
    }
  }
  return NextResponse.json({ ok: true });
}
