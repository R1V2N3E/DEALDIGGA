import { NextResponse } from "next/server";
import { getDb } from "@/db";
import {
  deleteSavedView,
  getSavedView,
  savedViewNameExists,
  setSavedViewFields,
} from "@/db/saved-views";
import { firstIssue, patchSavedViewInput } from "@/lib/saved-views";
import { stripSavedViewMetaParams } from "@/lib/screener-params";
import { requireSameOrigin } from "@/lib/security";

/**
 * PATCH /api/views/[id] {name? | state? | isDefault?} — rename, capture the
 * current screener state into the view, or set/unset the scope's default
 * (one default per thesis scope; setting one clears the previous).
 * Updating state never re-scopes the view: the thesis column is fixed at
 * creation, incoming meta params are stripped.
 * DELETE /api/views/[id] — remove the view.
 */

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const forbidden = requireSameOrigin(req);
  if (forbidden) return forbidden;
  const { id } = await ctx.params;
  const db = getDb();
  const existing = getSavedView(db, Number(id));
  if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const body: unknown = await req.json().catch(() => ({}));
  const parsed = patchSavedViewInput.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: firstIssue(parsed.error) }, { status: 400 });
  }
  const { name, state, isDefault } = parsed.data;
  if (name !== undefined && savedViewNameExists(db, existing.thesisId, name, existing.id)) {
    return NextResponse.json(
      { error: `A view named "${name}" already exists for this buy-box` },
      { status: 409 },
    );
  }
  const view = setSavedViewFields(db, existing.id, {
    name,
    state: state !== undefined ? stripSavedViewMetaParams(state) : undefined,
    isDefault,
  });
  return NextResponse.json({ view });
}

export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const forbidden = requireSameOrigin(req);
  if (forbidden) return forbidden;
  const { id } = await ctx.params;
  const removed = deleteSavedView(getDb(), Number(id));
  if (!removed) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
