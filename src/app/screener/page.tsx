import { Suspense } from "react";
import type { Metadata } from "next";
import { getDb, schema } from "@/db";
import { screenCompanies } from "@/db/screener";
import { listSavedViews } from "@/db/saved-views";
import { parseScreenerParams } from "@/lib/screener-params";
import { Screener, type ThesisOption } from "./_components/screener";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Screener" };

/**
 * Screener (ux charter §3). The server renders the first page + facets for
 * the URL's exact filter state (S6: reproducible from the URL alone); the
 * client component then owns updates via the API route with SQL-side
 * filtering (S9).
 */
export default async function ScreenerPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const sp = new URLSearchParams();
  for (const [key, value] of Object.entries(raw)) {
    const v = Array.isArray(value) ? value[0] : value;
    if (v !== undefined) sp.set(key, v);
  }
  const state = parseScreenerParams(sp);
  const db = getDb();
  const data = screenCompanies(db, { state, limit: 80, offset: 0, withFacets: true });
  const theses: ThesisOption[] = db
    .select({ id: schema.theses.id, name: schema.theses.name })
    .from(schema.theses)
    .all();
  // All scopes at once: the toolbar filters per thesis client-side and the
  // thesis switcher needs other scopes' defaults without a refetch.
  const views = listSavedViews(db);

  return (
    <Suspense fallback={null}>
      <Screener initialState={state} initialData={data} theses={theses} initialViews={views} />
    </Suspense>
  );
}
