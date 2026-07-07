import { NextResponse } from "next/server";
import { inArray } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { logAudit } from "@/db/audit";
import { pickScoreRows } from "@/db/screener";
import { requireSameOrigin } from "@/lib/security";

/**
 * Bulk CSV export (security charter §7.4). Confidential-class columns are
 * excluded by default: score/thesis-fit data (join rule §2.1) ships only
 * behind the explicit `includeScores` toggle, and notes, valuations,
 * outreach history, dossier content and officer birth data are never
 * exportable here at all. Every export writes an audit entry and embeds
 * export id + timestamp + actor in the file header.
 */

const MAX_EXPORT_ROWS = 5000;

function csvField(v: unknown): string {
  if (v === null || v === undefined) return "";
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export async function POST(req: Request) {
  const forbidden = requireSameOrigin(req);
  if (forbidden) return forbidden;
  const db = getDb();
  const body = (await req.json().catch(() => ({}))) as {
    ids?: unknown;
    thesisId?: number;
    includeScores?: boolean;
    filters?: string;
  };
  const ids = Array.isArray(body.ids)
    ? [...new Set(body.ids.filter((n): n is number => typeof n === "number" && Number.isInteger(n)))]
    : [];
  if (ids.length === 0) {
    return NextResponse.json({ error: "ids is required (non-empty array)" }, { status: 400 });
  }
  if (ids.length > MAX_EXPORT_ROWS) {
    return NextResponse.json({ error: `Export capped at ${MAX_EXPORT_ROWS} rows` }, { status: 400 });
  }
  const includeScores = body.includeScores === true;

  const companies = db
    .select()
    .from(schema.companies)
    .where(inArray(schema.companies.id, ids))
    .all();
  const order = new Map(ids.map((id, i) => [id, i]));
  companies.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  const scores = includeScores ? pickScoreRows(db, ids, body.thesisId) : new Map();

  const exportId = `exp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const ts = new Date().toISOString();
  const actor = "local-operator";
  const filename = `dealdigga-${exportId}.csv`;
  const classes = includeScores ? "public+registry+scores(confidential)" : "public+registry";

  const header = [
    "registry_key", "name", "country", "city", "region", "industry_code", "industry_label",
    "employees", "incorporated", "website", "registry_url", "last_synced_at",
    ...(includeScores
      ? ["score_status", "deal_score", "tier", "aq", "cp", "so", "dc", "score_computed_at"]
      : []),
  ];
  const lines = [
    // §7.4.4 attribution header — leaked files are attributable.
    `# DealDigga export ${exportId} · ${ts} · ${actor} · ${companies.length} rows · classes: ${classes}`,
    header.join(","),
  ];
  for (const c of companies) {
    const s = includeScores ? scores.get(c.id) : undefined;
    const employees =
      c.employeesCount ??
      (c.employeesMin !== null && c.employeesMax !== null ? `${c.employeesMin}-${c.employeesMax}` : null);
    lines.push(
      [
        c.registryKey, c.name, c.country, c.city, c.region, c.industryCode, c.industryLabel,
        employees, c.incorporated, c.website, c.registryUrl, c.lastSyncedAt,
        ...(includeScores
          ? [s?.status, s?.dealScore, s?.tier, s?.aq, s?.cp, s?.so, s?.dc, s?.computedAt]
          : []),
      ]
        .map(csvField)
        .join(","),
    );
  }

  logAudit(db, "export", filename, {
    exportId,
    rows: companies.length,
    classes,
    filters: body.filters ?? "",
    thesisId: body.thesisId ?? null,
  });

  return new NextResponse(lines.join("\r\n") + "\r\n", {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
