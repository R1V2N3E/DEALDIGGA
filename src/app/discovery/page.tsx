import { redirect } from "next/navigation";

/**
 * Discovery became the Screener (ux charter §2 route table). Old links and
 * bookmarks land here; legacy params map onto the screener's URL-state
 * contract (src/lib/screener-params.ts) so they keep working.
 */
export default async function DiscoveryRedirect({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const sp = new URLSearchParams();
  const thesis = one(raw.thesisId) ?? one(raw.thesis);
  if (thesis) sp.set("thesis", thesis);
  const q = one(raw.q);
  if (q) sp.set("q", q);
  const country = one(raw.country);
  if (country) sp.set("country", country);
  const status = one(raw.status);
  if (status) sp.set("status", status);
  const minScore = one(raw.minScore);
  if (minScore) sp.set("smin", minScore);
  const sort = one(raw.sort);
  if (sort) sp.set("sort", sort);
  const qs = sp.toString();
  redirect(qs ? `/screener?${qs}` : "/screener");
}
