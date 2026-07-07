/**
 * Command-palette + global-keymap contract (ux charter §1.1). Pure module —
 * no React, no db — shared by the palette UI, the `g`-navigation handler,
 * the company-search API route and tests.
 */

export interface NavTarget {
  id: string;
  label: string;
  route: string;
  /** Second key of the `g` sequence (charter §1.1). */
  gKey: string;
  keywords: string[];
}

/**
 * Sections reachable today. The charter §1.1 additionally reserves
 * `g c` (Companies) and `g v` (Valuation) — bind them when those routes
 * exist; inventing targets for missing surfaces would be a dead end (U4).
 * R-10 chat-first IA: `/` is the assistant conversation surface ("Home",
 * `g d` kept for muscle memory); the KPI dashboard moved to /overview (`g o`).
 */
export const NAV_TARGETS: NavTarget[] = [
  { id: "home", label: "Home", route: "/", gKey: "d", keywords: ["assistant", "chat", "ask", "ai", "dig", "conversation", "start"] },
  { id: "overview", label: "Overview", route: "/overview", gKey: "o", keywords: ["dashboard", "kpi", "briefing", "funnel", "scan status", "stats"] },
  { id: "screener", label: "Screener", route: "/screener", gKey: "s", keywords: ["targets", "ranked", "table", "filter", "universe", "companies"] },
  { id: "theses", label: "Buy-Boxes", route: "/theses", gKey: "t", keywords: ["thesis", "theses", "buybox", "buy box", "criteria", "weights", "gates"] },
  { id: "pipeline", label: "Pipeline", route: "/pipeline", gKey: "p", keywords: ["deals", "kanban", "crm", "stages", "board"] },
  { id: "watchtower", label: "Watchtower", route: "/alerts", gKey: "w", keywords: ["alerts", "inbox", "signals", "monitoring", "notifications"] },
  { id: "settings", label: "Settings", route: "/settings", gKey: ",", keywords: ["preferences", "connectors", "ai provider", "keys", "appearance", "data health"] },
];

/** Route for a completed `g <key>` sequence, or null when unbound. */
export function gTargetRoute(key: string): string | null {
  return NAV_TARGETS.find((t) => t.gKey === key)?.route ?? null;
}

// ----------------------------------------------------------------- ranking

function isSubsequence(query: string, text: string): boolean {
  let i = 0;
  for (const ch of text) {
    if (ch === query[i]) i++;
    if (i === query.length) return true;
  }
  return query.length === 0;
}

/**
 * Deterministic fuzzy rank of `query` against a label + keywords.
 * 0 = no match; higher = better. Tiers: exact label > label prefix >
 * word prefix > label substring > keyword prefix > keyword substring >
 * label subsequence.
 */
export function rankMatch(query: string, label: string, keywords: string[] = []): number {
  const q = query.trim().toLowerCase();
  if (q.length === 0) return 1;
  const l = label.toLowerCase();
  if (l === q) return 100;
  if (l.startsWith(q)) return 90;
  if (l.split(/[\s/,-]+/).some((w) => w.startsWith(q))) return 75;
  if (l.includes(q)) return 60;
  for (const k of keywords) {
    const kw = k.toLowerCase();
    if (kw === q || kw.startsWith(q)) return 50;
    if (kw.includes(q)) return 35;
  }
  if (q.length >= 2 && isSubsequence(q, l)) return 15;
  return 0;
}

/** Filter + rank entries for a query; stable order within equal scores. */
export function filterByQuery<T>(
  items: T[],
  query: string,
  accessor: (item: T) => { label: string; keywords?: string[] },
): T[] {
  return items
    .map((item, index) => {
      const { label, keywords } = accessor(item);
      return { item, index, score: rankMatch(query, label, keywords) };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((r) => r.item);
}

// ------------------------------------------------------------------ search

/** Escape %, _ and \ for a SQL LIKE pattern with ESCAPE '\'. */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** Row shape of GET /api/companies/search (palette company jump). */
export interface CompanySearchItem {
  id: number;
  name: string;
  country: string;
  city: string | null;
  registryKey: string;
  industryLabel: string | null;
  dealScore: number | null;
  dc: number | null;
  tier: string | null;
}
