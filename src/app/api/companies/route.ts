import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { listCompanies, type CompanyListFilters } from "@/db/queries";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const p = url.searchParams;
  const filters: CompanyListFilters = {
    thesisId: p.get("thesisId") ? Number(p.get("thesisId")) : undefined,
    q: p.get("q") ?? undefined,
    country: p.get("country") ?? undefined,
    minComposite: p.get("minScore") ? Number(p.get("minScore")) : undefined,
    sort: (p.get("sort") as CompanyListFilters["sort"]) ?? undefined,
    limit: p.get("limit") ? Number(p.get("limit")) : 100,
    offset: p.get("offset") ? Number(p.get("offset")) : 0,
  };
  return NextResponse.json(listCompanies(getDb(), filters));
}
