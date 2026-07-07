import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { createSavedView, listSavedViews, savedViewNameExists } from "@/db/saved-views";
import { createSavedViewInput, firstIssue } from "@/lib/saved-views";
import { parseScreenerParams, stripSavedViewMetaParams } from "@/lib/screener-params";
import { requireSameOrigin } from "@/lib/security";

/**
 * Saved screener views (ux charter §3 S7, roadmap R-03b).
 * GET  /api/views            → every view (palette, toolbar preload)
 * GET  /api/views?thesis=5   → views scoped to thesis 5
 * GET  /api/views?thesis=    → views of the thesis-less screener context
 * POST /api/views {name, state} → create; the thesis scope is derived from
 * the state string's own thesis param, then meta params are stripped —
 * the stored state is exactly what the URL contract will reproduce.
 */

export async function GET(req: Request) {
  const raw = new URL(req.url).searchParams.get("thesis");
  const scope = raw === null ? undefined : /^\d+$/.test(raw) ? Number(raw) : null;
  return NextResponse.json({ views: listSavedViews(getDb(), scope) });
}

export async function POST(req: Request) {
  const forbidden = requireSameOrigin(req);
  if (forbidden) return forbidden;
  const body: unknown = await req.json().catch(() => ({}));
  const parsed = createSavedViewInput.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: firstIssue(parsed.error) }, { status: 400 });
  }
  const db = getDb();
  const { name, state } = parsed.data;
  const thesisId = parseScreenerParams(new URLSearchParams(state)).thesis ?? null;
  if (savedViewNameExists(db, thesisId, name)) {
    return NextResponse.json(
      { error: `A view named "${name}" already exists for this buy-box` },
      { status: 409 },
    );
  }
  const view = createSavedView(db, { thesisId, name, state: stripSavedViewMetaParams(state) });
  return NextResponse.json({ view }, { status: 201 });
}
