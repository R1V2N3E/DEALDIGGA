import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * Polite fetch shared by all connectors: identifying User-Agent, per-host
 * throttling, in-memory response cache with TTL, timeouts, and the security
 * charter §5 controls — host allowlisting for registry calls, an SSRF guard
 * for the one legitimate arbitrary-URL path (website probes), manual
 * redirect validation, and a stream-level response size cap (F5).
 *
 * Throttle policy (security charter §5.5 / F6) — default max 1 request/s per
 * host, overridden only where the source documents a higher allowance:
 *  - recherche-entreprises.api.gouv.fr documents 7 req/s → we run ≤ ~3/s.
 *  - api.gleif.org documents 60 req/min → the 1 req/s default fits exactly.
 *  - data.brreg.no publishes no hard limit → conservative 1 req/s default.
 *  - cvrapi.dk asks for modest fair-use volume → 1 req/s + per-scan caps.
 *  - data.epo.org (linked-data SPARQL) publishes fair-use terms, no hard
 *    limit → 1 req/s default, 1 request per company, 24h response cache.
 *  - data.ademe.fr (data-fair API) publishes no hard limit → 1 req/s default.
 *  - www.handelsregister.de: ToS cap 60 requests/hour (criminal exposure per
 *    docs/german-registry-access.md) → 72s min interval (≤50/h) here, plus a
 *    rolling-hour hard budget inside the connector itself (belt and braces).
 */

const USER_AGENT = "DealScout/0.1 (open-data M&A research; local single-user tool)";
const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_TTL_MS = 6 * 3600 * 1000;
const DEFAULT_MIN_INTERVAL_PER_HOST_MS = 1000;
const HOST_MIN_INTERVAL_MS: Record<string, number> = {
  "recherche-entreprises.api.gouv.fr": 300, // documented allowance: 7 req/s
  "www.handelsregister.de": 72_000, // ToS: 60/h hard cap → ≤50/h with headroom
};
const DEFAULT_MAX_BODY_BYTES = 10 * 1024 * 1024;
const MAX_REDIRECTS = 3;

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
  /**
   * Exact hostnames this call may reach (charter §5.2). Registry connectors
   * must pass their declared base hosts. Mutually exclusive with publicWeb.
   */
  allowedHosts?: string[];
  /**
   * SSRF-guarded mode for registry-supplied / arbitrary URLs (charter §5.3):
   * DNS-resolves the host and rejects private/loopback/link-local/CGNAT
   * ranges, re-checking on every redirect hop.
   */
  publicWeb?: boolean;
  /** Stream-level response cap in bytes; reading stops at the cap (F5). */
  maxBodyBytes?: number;
}

export interface PoliteResponse {
  status: number;
  body: string;
  fromCache: boolean;
  /** Response headers of the final hop; absent on cache hits. Needed by
   *  session-based portals (Set-Cookie) — most connectors can ignore it. */
  headers?: Headers;
}

/** True for loopback, private, link-local, CGNAT, multicast, reserved ranges. */
function isForbiddenIp(addr: string): boolean {
  const family = isIP(addr);
  if (family === 4) {
    const parts = addr.split(".").map(Number);
    const [a, b] = parts;
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    return (
      a === 0 || // 0.0.0.0/8
      a === 10 || // 10/8
      a === 127 || // 127/8 loopback
      (a === 100 && b >= 64 && b <= 127) || // 100.64/10 CGNAT
      (a === 169 && b === 254) || // 169.254/16 link-local + cloud metadata
      (a === 172 && b >= 16 && b <= 31) || // 172.16/12
      (a === 192 && b === 168) || // 192.168/16
      (a === 192 && b === 0 && parts[2] === 0) || // 192.0.0.0/24
      (a === 198 && (b === 18 || b === 19)) || // 198.18/15 benchmarking
      a >= 224 // multicast + reserved + broadcast
    );
  }
  if (family === 6) {
    const lower = addr.toLowerCase();
    // IPv4-mapped IPv6 (::ffff:a.b.c.d) — check the embedded IPv4.
    const v4 = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (v4) return isForbiddenIp(v4[1]);
    if (lower === "::" || lower === "::1") return true; // unspecified / loopback
    const first = lower.split(":")[0] || "0";
    const firstNum = parseInt(first, 16);
    if ((firstNum & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((firstNum & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    return false;
  }
  return true; // not an IP — caller resolves first
}

/** Charter §5.2/§5.3: scheme check, credential strip, allowlist / IP guard. */
async function assertUrlAllowed(url: URL, opts: PoliteFetchOptions): Promise<void> {
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`politeFetch: scheme not allowed: ${url.protocol}`);
  }
  url.username = "";
  url.password = "";
  if (opts.allowedHosts && opts.allowedHosts.length > 0) {
    if (!opts.allowedHosts.includes(url.hostname)) {
      throw new Error(`politeFetch: host not in connector allowlist: ${url.hostname}`);
    }
    return;
  }
  if (opts.publicWeb) {
    if (isIP(url.hostname)) {
      if (isForbiddenIp(url.hostname)) {
        throw new Error(`politeFetch: forbidden IP literal: ${url.hostname}`);
      }
      return;
    }
    let addrs;
    try {
      addrs = await lookup(url.hostname, { all: true });
    } catch {
      throw new Error(`politeFetch: DNS resolution failed for ${url.hostname}`);
    }
    if (addrs.length === 0 || addrs.some((a) => isForbiddenIp(a.address))) {
      throw new Error(`politeFetch: host resolves to a forbidden range: ${url.hostname}`);
    }
    return;
  }
  throw new Error(
    "politeFetch: caller must pass allowedHosts (registry connector) or publicWeb (SSRF-guarded)",
  );
}

/** Read at most `cap` bytes from the response body, then stop (F5). */
async function readBodyCapped(res: Response, cap: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (total + value.byteLength > cap) {
      chunks.push(value.slice(0, cap - total));
      total = cap;
      await reader.cancel().catch(() => {});
      break;
    }
    chunks.push(value);
    total += value.byteLength;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder().decode(merged);
}

async function throttleHost(host: string): Promise<void> {
  const minInterval = HOST_MIN_INTERVAL_MS[host] ?? DEFAULT_MIN_INTERVAL_PER_HOST_MS;
  const last = hostLast.get(host) ?? 0;
  const wait = last + minInterval - Date.now();
  if (wait > 0) await sleep(wait);
  hostLast.set(host, Date.now());
}

export async function politeFetch(url: string, opts: PoliteFetchOptions = {}): Promise<PoliteResponse> {
  const method = opts.method ?? "GET";
  const cacheKey = `${method} ${url} ${opts.body ?? ""}`;
  const ttl = opts.ttlMs ?? DEFAULT_TTL_MS;
  const cap = opts.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;

  if (method === "GET") {
    const hit = cache.get(cacheKey);
    if (hit && Date.now() - hit.at < ttl) {
      return { status: hit.status, body: hit.body, fromCache: true };
    }
  }

  const controller = new AbortController();
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    let currentUrl = new URL(url);
    let res: Response;
    let hops = 0;
    for (;;) {
      await assertUrlAllowed(currentUrl, opts);
      await throttleHost(currentUrl.host);
      // Arm the timeout only after the polite wait: long throttle intervals
      // (e.g. 72s for handelsregister.de) must not consume the fetch budget.
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => controller.abort(), timeoutMs);
      res = await fetch(currentUrl, {
        method,
        headers: { "User-Agent": USER_AGENT, Accept: "application/json", ...opts.headers },
        body: opts.body,
        signal: controller.signal,
        cache: "no-store",
        redirect: "manual", // every hop re-passes the allowlist/IP guard
      });
      const location = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && location && method === "GET") {
        if (++hops > MAX_REDIRECTS) {
          throw new Error(`politeFetch: too many redirects for ${url}`);
        }
        res.body?.cancel().catch(() => {});
        currentUrl = new URL(location, currentUrl);
        continue;
      }
      break;
    }
    const body = await readBodyCapped(res, cap);
    if (method === "GET" && res.status < 500) {
      cache.set(cacheKey, { at: Date.now(), status: res.status, body });
      if (cache.size > 2000) {
        const oldest = [...cache.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, 500);
        for (const [k] of oldest) cache.delete(k);
      }
    }
    return { status: res.status, body, fromCache: false, headers: res.headers };
  } finally {
    if (timer) clearTimeout(timer);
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
