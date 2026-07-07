import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { screenCompanies } from "@/db/screener";
import { parseScreenerParams } from "@/lib/screener-params";

/**
 * Screener read endpoint (ux charter §3): SQL-side filtering, sorting and
 * counting over the company universe; one page of rows per request plus,
 * on demand (`facets=1`), live facet counts computed against the other
 * active facets. Filter params are the URL-state contract in
 * src/lib/screener-params.ts (legacy discovery params stay readable).
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const p = url.searchParams;
  const state = parseScreenerParams(p);
  const limit = p.get("limit") ? Number(p.get("limit")) : 80;
  const offset = p.get("offset") ? Number(p.get("offset")) : 0;
  const withFacets = p.get("facets") === "1";
  const result = screenCompanies(getDb(), {
    state,
    limit: Number.isFinite(limit) ? limit : 80,
    offset: Number.isFinite(offset) ? offset : 0,
    withFacets,
  });
  return NextResponse.json(result);
}
