import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "@/db";
import { escapeLike, type CompanySearchItem } from "@/lib/palette";

/**
 * Read-only company lookup backing the command palette's fuzzy jump
 * (ux charter §1.1). Matches name, registry key or registry id; each hit
 * carries its best stored DealScore with DC + tier so the palette never
 * shows a score without its confidence companion (U9). Prefix matches on
 * the name rank first, then higher-scored companies.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const q = (url.searchParams.get("q") ?? "").trim();
  const limitParam = url.searchParams.get("limit");
  const limitRaw = limitParam === null ? NaN : Number(limitParam);
  const limit = Number.isFinite(limitRaw) ? Math.min(20, Math.max(1, Math.floor(limitRaw))) : 8;
  if (q.length < 2) return NextResponse.json({ items: [] });

  const contains = `%${escapeLike(q)}%`;
  const prefix = `${escapeLike(q)}%`;
  const items = getDb().all(sql`
    SELECT c.id AS id, c.name AS name, c.country AS country, c.city AS city,
           c.registry_key AS registryKey, c.industry_label AS industryLabel,
           best.deal_score AS dealScore, best.dc AS dc, best.tier AS tier
    FROM companies c
    LEFT JOIN (
      SELECT company_id, deal_score, dc, tier FROM (
        SELECT s.company_id, s.deal_score, s.dc, s.tier,
               ROW_NUMBER() OVER (PARTITION BY s.company_id ORDER BY s.deal_score DESC) AS rn
        FROM scores s
        WHERE s.deal_score IS NOT NULL
      ) WHERE rn = 1
    ) best ON best.company_id = c.id
    WHERE c.name LIKE ${contains} ESCAPE '\\'
       OR c.registry_key LIKE ${contains} ESCAPE '\\'
       OR c.registry_id LIKE ${contains} ESCAPE '\\'
    ORDER BY (c.name LIKE ${prefix} ESCAPE '\\') DESC,
             (best.deal_score IS NULL) ASC,
             best.deal_score DESC,
             c.name ASC
    LIMIT ${limit}
  `) as CompanySearchItem[];

  return NextResponse.json({ items });
}
