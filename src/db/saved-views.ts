import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { nowIso, schema, type DB } from "@/db";
import type { SavedViewDto } from "@/lib/screener-params";

/**
 * Saved-view persistence (ux charter §3 S7, roadmap R-03b). Scoping is
 * per thesis in SQL: a scope is either a thesis id or NULL (the thesis-less
 * "Best score (any buy-box)" context). At most one default per scope,
 * enforced transactionally in setSavedViewFields.
 */

const baseSelect = {
  id: schema.savedViews.id,
  thesisId: schema.savedViews.thesisId,
  thesisName: schema.theses.name,
  name: schema.savedViews.name,
  state: schema.savedViews.state,
  isDefault: schema.savedViews.isDefault,
  createdAt: schema.savedViews.createdAt,
  updatedAt: schema.savedViews.updatedAt,
};

function scopeFilter(scope: number | null) {
  return scope === null ? isNull(schema.savedViews.thesisId) : eq(schema.savedViews.thesisId, scope);
}

/**
 * List saved views. `scope`: a thesis id for that thesis's views, null for
 * the thesis-less context, undefined for every view (palette, preload).
 * Defaults first, then name (case-insensitive).
 */
export function listSavedViews(db: DB, scope?: number | null): SavedViewDto[] {
  return db
    .select(baseSelect)
    .from(schema.savedViews)
    .leftJoin(schema.theses, eq(schema.savedViews.thesisId, schema.theses.id))
    .where(scope === undefined ? undefined : scopeFilter(scope))
    .orderBy(
      sql`${schema.savedViews.isDefault} DESC`,
      sql`${schema.savedViews.name} COLLATE NOCASE ASC`,
    )
    .all();
}

export function getSavedView(db: DB, id: number): SavedViewDto | undefined {
  return db
    .select(baseSelect)
    .from(schema.savedViews)
    .leftJoin(schema.theses, eq(schema.savedViews.thesisId, schema.theses.id))
    .where(eq(schema.savedViews.id, id))
    .get();
}

/** Case-insensitive name collision check within one thesis scope. */
export function savedViewNameExists(
  db: DB,
  scope: number | null,
  name: string,
  excludeId?: number,
): boolean {
  const row = db
    .select({ id: schema.savedViews.id })
    .from(schema.savedViews)
    .where(
      and(
        scopeFilter(scope),
        sql`lower(${schema.savedViews.name}) = lower(${name})`,
        excludeId !== undefined ? ne(schema.savedViews.id, excludeId) : undefined,
      ),
    )
    .get();
  return row !== undefined;
}

export function createSavedView(
  db: DB,
  input: { thesisId: number | null; name: string; state: string },
): SavedViewDto {
  const now = nowIso();
  const row = db
    .insert(schema.savedViews)
    .values({
      thesisId: input.thesisId,
      name: input.name,
      state: input.state,
      createdAt: now,
      updatedAt: now,
    })
    .returning({ id: schema.savedViews.id })
    .get();
  // Re-read through the join so thesisName is populated.
  return getSavedView(db, row.id)!;
}

/**
 * Patch a view. Setting isDefault=true clears the previous default of the
 * same scope in the same transaction; the thesis scope itself never changes.
 */
export function setSavedViewFields(
  db: DB,
  id: number,
  patch: { name?: string; state?: string; isDefault?: boolean },
): SavedViewDto | undefined {
  const existing = getSavedView(db, id);
  if (!existing) return undefined;
  db.transaction((tx) => {
    if (patch.isDefault === true) {
      tx.update(schema.savedViews)
        .set({ isDefault: false })
        .where(and(scopeFilter(existing.thesisId), ne(schema.savedViews.id, id)))
        .run();
    }
    tx.update(schema.savedViews)
      .set({
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.state !== undefined ? { state: patch.state } : {}),
        ...(patch.isDefault !== undefined ? { isDefault: patch.isDefault } : {}),
        updatedAt: nowIso(),
      })
      .where(eq(schema.savedViews.id, id))
      .run();
  });
  return getSavedView(db, id);
}

/** Returns false when the id did not exist. */
export function deleteSavedView(db: DB, id: number): boolean {
  const res = db.delete(schema.savedViews).where(eq(schema.savedViews.id, id)).run();
  return res.changes > 0;
}
