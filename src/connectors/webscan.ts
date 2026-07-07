import type { WebFact } from "@/lib/types";
import { politeFetch } from "./http";
import {
  detectLanguageCount,
  extractWebFacts,
  htmlToText,
  parseRobots,
  selectSubpages,
  type PageText,
} from "./webscan-extract";

/**
 * Website enrichment scan (P1-05): a robots-aware, polite mini-crawl of a
 * company's own site — homepage plus up to MAX_SUBPAGES keyword-selected
 * subpages (about/products/quality/careers/references) — feeding the
 * deterministic extractors in webscan-extract.ts.
 *
 * Politeness/security posture:
 * - Every request goes through politeFetch publicWeb: SSRF guard, redirect
 *   re-validation, 1 req/s per-host throttle, stream-level body cap.
 * - robots.txt is fetched first and honored for all subpage fetches
 *   (security charter §5.5: beyond a single homepage probe → robots-aware).
 * - Page count is hard-capped (1 robots + 1 homepage + ≤5 subpages), body
 *   capped at 2 MB per page, and results cached 7 days via the politeFetch
 *   TTL cache so re-scores don't re-crawl.
 */

const MAX_SUBPAGES = 5;
const PAGE_CAP_BYTES = 2 * 1024 * 1024;
const CRAWL_TTL_MS = 7 * 24 * 3600 * 1000;
const PAGE_TIMEOUT_MS = 12_000;

export interface WebScanResult {
  /** Final homepage URL after normalization (https default). */
  url: string;
  ok: boolean;
  httpStatus?: number;
  /** Homepage title + copyright year (supersedes the legacy websignal probe). */
  title?: string;
  copyrightYear?: number;
  pagesFetched: number;
  robotsRespected: boolean;
  facts: WebFact[];
  fetchedAt: string;
  error?: string;
}

function normalizeUrl(rawUrl: string): string {
  return /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
}

/** Providers whose domains identify a mailbox, not a company website. */
const GENERIC_MAIL_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "hotmail.com", "hotmail.fr", "hotmail.no", "outlook.com",
  "outlook.fr", "live.com", "live.no", "live.dk", "live.fr", "msn.com", "yahoo.com",
  "yahoo.fr", "yahoo.no", "yahoo.dk", "icloud.com", "me.com", "mac.com", "aol.com",
  "protonmail.com", "proton.me", "mail.com", "gmx.de", "gmx.net", "gmx.at", "web.de",
  "t-online.de", "freenet.de", "online.no", "broadpark.no", "frisurf.no", "c2i.net",
  "epost.no", "altibox.no", "getmail.no", "mail.dk", "post.dk", "youmail.dk",
  "wanadoo.fr", "orange.fr", "free.fr", "laposte.net", "sfr.fr", "neuf.fr", "bbox.fr",
]);

/**
 * Derive a probable company website from a registry contact e-mail domain.
 * Generic mailbox providers never qualify. The caller treats the result as a
 * candidate: scan results are persisted only when the fetch succeeds.
 */
export function websiteFromEmail(email: string | null | undefined): string | undefined {
  if (!email) return undefined;
  const domain = email.split("@")[1]?.trim().toLowerCase();
  if (!domain || !domain.includes(".") || GENERIC_MAIL_DOMAINS.has(domain)) return undefined;
  return `https://${domain}`;
}

async function fetchPage(url: string): Promise<{ status: number; body: string } | null> {
  try {
    const res = await politeFetch(url, {
      headers: { Accept: "text/html,*/*" },
      timeoutMs: PAGE_TIMEOUT_MS,
      ttlMs: CRAWL_TTL_MS,
      publicWeb: true,
      maxBodyBytes: PAGE_CAP_BYTES,
    });
    return { status: res.status, body: res.body };
  } catch {
    return null;
  }
}

/**
 * Crawl a company site and extract deterministic, evidence-backed facts.
 * Never throws: failures come back as { ok: false } so the enrichment queue
 * can record the attempt and move on.
 */
export async function scanWebsite(
  rawUrl: string,
  opts: { officerNames?: string[] } = {},
): Promise<WebScanResult> {
  const url = normalizeUrl(rawUrl);
  const fetchedAt = new Date().toISOString();
  let origin: URL;
  try {
    origin = new URL(url);
  } catch {
    return { url, ok: false, pagesFetched: 0, robotsRespected: true, facts: [], fetchedAt, error: "invalid URL" };
  }

  // 1. robots.txt (missing/unreachable robots = allow-all per convention).
  let robots = parseRobots("");
  const robotsRes = await fetchPage(new URL("/robots.txt", origin).toString());
  if (robotsRes && robotsRes.status === 200) {
    robots = parseRobots(robotsRes.body);
  }

  // 2. Homepage.
  const homepage = await fetchPage(url);
  if (!homepage || homepage.status >= 400) {
    return {
      url,
      ok: false,
      httpStatus: homepage?.status,
      pagesFetched: homepage ? 1 : 0,
      robotsRespected: true,
      facts: [],
      fetchedAt,
      error: homepage ? `HTTP ${homepage.status}` : "fetch failed",
    };
  }

  const pages: PageText[] = [{ url, text: htmlToText(homepage.body) }];
  const languageCount = detectLanguageCount(homepage.body);
  const titleMatch = homepage.body.match(/<title[^>]*>([^<]{1,200})<\/title>/i);
  const copyrightYears = [...homepage.body.matchAll(/(?:©|&copy;|copyright)\s*(?:\d{4}\s*[-–]\s*)?(\d{4})/gi)]
    .map((m) => Number(m[1]))
    .filter((y) => y >= 1995 && y <= new Date().getFullYear() + 1);

  // 3. Keyword-selected subpages, robots-filtered, hard-capped.
  const candidates = selectSubpages(url, homepage.body, MAX_SUBPAGES);
  for (const candidate of candidates) {
    const path = new URL(candidate).pathname;
    if (!robots.isAllowed(path)) continue;
    const page = await fetchPage(candidate);
    if (page && page.status === 200 && page.body.length > 0) {
      pages.push({ url: candidate, text: htmlToText(page.body) });
    }
  }

  // 4. Deterministic extraction with per-fact evidence.
  const facts = extractWebFacts(pages, { officerNames: opts.officerNames, languageCount }, fetchedAt);

  return {
    url,
    ok: true,
    httpStatus: homepage.status,
    title: titleMatch?.[1]?.trim(),
    copyrightYear: copyrightYears.length > 0 ? Math.max(...copyrightYears) : undefined,
    pagesFetched: pages.length,
    robotsRespected: true,
    facts,
    fetchedAt,
  };
}
