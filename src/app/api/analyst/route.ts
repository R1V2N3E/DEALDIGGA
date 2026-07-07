import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { parseQuery } from "@/ai/features";

export const maxDuration = 60;

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { question?: string };
  if (!body.question?.trim()) {
    return NextResponse.json({ error: "question is required" }, { status: 400 });
  }
  const parsed = await parseQuery(getDb(), body.question.trim());
  return NextResponse.json({ parsed });
}
