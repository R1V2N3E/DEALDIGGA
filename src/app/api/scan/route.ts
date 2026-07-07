import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { runScan } from "@/connectors/sync";
import { requireSameOrigin } from "@/lib/security";

export const maxDuration = 300;

export async function POST(req: Request) {
  const forbidden = requireSameOrigin(req);
  if (forbidden) return forbidden;
  const body = (await req.json().catch(() => ({}))) as { thesisId?: number };
  if (!body.thesisId) {
    return NextResponse.json({ error: "thesisId is required" }, { status: 400 });
  }
  try {
    const result = await runScan(getDb(), body.thesisId);
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Scan failed" },
      { status: 500 },
    );
  }
}
