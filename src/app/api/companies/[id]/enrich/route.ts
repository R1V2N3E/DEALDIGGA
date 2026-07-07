import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { enrichCompany } from "@/connectors/sync";

export const maxDuration = 120;

export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  try {
    const result = await enrichCompany(getDb(), Number(id));
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Enrich failed" },
      { status: 500 },
    );
  }
}
