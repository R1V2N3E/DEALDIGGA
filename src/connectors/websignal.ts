import type { WebSignal } from "@/lib/types";
import { politeFetch } from "./http";

/**
 * Website freshness probe: fetches a company homepage and extracts the page
 * title, the most recent copyright year, and the Last-Modified header. A
 * years-stale site is a classic "owner winding down" signal.
 */
export async function probeWebsite(rawUrl: string): Promise<WebSignal> {
  const url = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
  const fetchedAt = new Date().toISOString();
  try {
    const res = await politeFetch(url, {
      headers: { Accept: "text/html,*/*" },
      timeoutMs: 12_000,
      ttlMs: 24 * 3600 * 1000,
      // Registry-supplied URL — full SSRF guard + 2 MB stream cap (charter §5.3).
      publicWeb: true,
      maxBodyBytes: 2 * 1024 * 1024,
    });
    if (res.status >= 400) {
      return { url, ok: false, httpStatus: res.status, fetchedAt };
    }
    const html = res.body.slice(0, 200_000);
    const titleMatch = html.match(/<title[^>]*>([^<]{1,200})<\/title>/i);
    const yearMatches = [...html.matchAll(/(?:©|&copy;|copyright)\s*(?:\d{4}\s*[-–]\s*)?(\d{4})/gi)]
      .map((m) => Number(m[1]))
      .filter((y) => y >= 1995 && y <= new Date().getFullYear() + 1);
    return {
      url,
      ok: true,
      httpStatus: res.status,
      title: titleMatch?.[1]?.trim(),
      copyrightYear: yearMatches.length > 0 ? Math.max(...yearMatches) : undefined,
      fetchedAt,
    };
  } catch {
    return { url, ok: false, fetchedAt };
  }
}
