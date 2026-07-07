import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { getCompanyDetail } from "@/db/queries";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const detail = getCompanyDetail(getDb(), Number(id));
  if (!detail) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json(detail);
}
