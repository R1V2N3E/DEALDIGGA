import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { getWatchlist, setWatchlist } from "@/db/screener";
import { requireSameOrigin } from "@/lib/security";

/**
 * Per-company watch flags backing the screener's watch bulk action
 * (ux charter §3 S8). v1 single-user storage is the settings KV table
 * (`watchlist` = JSON id array) — no schema change; watchtower's
 * per-company triggers can consume the same list later.
 */

export async function GET() {
  return NextResponse.json({ ids: getWatchlist(getDb()) });
}

export async function POST(req: Request) {
  const forbidden = requireSameOrigin(req);
  if (forbidden) return forbidden;
  const db = getDb();
  const body = (await req.json().catch(() => ({}))) as { add?: unknown; remove?: unknown };
  const clean = (v: unknown): number[] =>
    Array.isArray(v) ? v.filter((n): n is number => typeof n === "number" && Number.isInteger(n)) : [];
  const add = clean(body.add);
  const remove = clean(body.remove);
  if (add.length === 0 && remove.length === 0) {
    return NextResponse.json({ error: "add or remove ids required" }, { status: 400 });
  }
  const current = new Set(getWatchlist(db));
  for (const id of add) current.add(id);
  for (const id of remove) current.delete(id);
  setWatchlist(db, [...current]);
  return NextResponse.json({ ids: [...current].sort((a, b) => a - b) });
}
