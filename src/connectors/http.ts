/**
 * Polite fetch shared by all connectors: identifying User-Agent, per-host
 * throttling, in-memory response cache with TTL, and timeouts. Keeps us well
 * within the public sources' fair-use expectations.
 */

const USER_AGENT = "DealScout/0.1 (open-data M&A research; local single-user tool)";
const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_TTL_MS = 6 * 3600 * 1000;
const MIN_INTERVAL_PER_HOST_MS = 300;

interface CacheEntry {
  at: number;
  status: number;
  body: string;
}

const globalState = globalThis as unknown as {
  __dsHttpCache?: Map<string, CacheEntry>;
  __dsHostLast?: Map<string, number>;
};
const cache = (globalState.__dsHttpCache ??= new Map<string, CacheEntry>());
const hostLast = (globalState.__dsHostLast ??= new Map<string, number>());

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export interface PoliteFetchOptions {
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
  ttlMs?: number;
  timeoutMs?: number;
}

export interface PoliteResponse {
  status: number;
  body: string;
  fromCache: boolean;
}

export async function politeFetch(url: string, opts: PoliteFetchOptions = {}): Promise<PoliteResponse> {
  const method = opts.method ?? "GET";
  const cacheKey = `${method} ${url} ${opts.body ?? ""}`;
  const ttl = opts.ttlMs ?? DEFAULT_TTL_MS;

  if (method === "GET") {
    const hit = cache.get(cacheKey);
    if (hit && Date.now() - hit.at < ttl) {
      return { status: hit.status, body: hit.body, fromCache: true };
    }
  }

  const host = new URL(url).host;
  const last = hostLast.get(host) ?? 0;
  const wait = last + MIN_INTERVAL_PER_HOST_MS - Date.now();
  if (wait > 0) await sleep(wait);
  hostLast.set(host, Date.now());

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method,
      headers: { "User-Agent": USER_AGENT, Accept: "application/json", ...opts.headers },
      body: opts.body,
      signal: controller.signal,
      cache: "no-store",
    });
    const body = await res.text();
    if (method === "GET" && res.status < 500) {
      cache.set(cacheKey, { at: Date.now(), status: res.status, body });
      if (cache.size > 2000) {
        const oldest = [...cache.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, 500);
        for (const [k] of oldest) cache.delete(k);
      }
    }
    return { status: res.status, body, fromCache: false };
  } finally {
    clearTimeout(timer);
  }
}

export async function politeJson<T>(url: string, opts: PoliteFetchOptions = {}): Promise<{ status: number; data: T | null; fromCache: boolean }> {
  const res = await politeFetch(url, opts);
  if (!res.body) return { status: res.status, data: null, fromCache: res.fromCache };
  try {
    return { status: res.status, data: JSON.parse(res.body) as T, fromCache: res.fromCache };
  } catch {
    return { status: res.status, data: null, fromCache: res.fromCache };
  }
}

export function qs(params: Record<string, string | number | boolean | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== "") sp.set(k, String(v));
  }
  return sp.toString();
}
