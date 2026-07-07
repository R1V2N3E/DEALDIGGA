/** Formatting + small geo helpers shared by UI and AI fallback content. */

const COMPACT_SUFFIX: Record<string, string> = { k: "K", m: "M", bn: "B", tn: "T" };

export function formatMoney(
  amount: number | null | undefined,
  currency = "EUR",
  opts: { compact?: boolean } = { compact: true },
): string {
  if (amount === null || amount === undefined || Number.isNaN(amount)) return "—";
  const fmt = new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency,
    notation: opts.compact ? "compact" : "standard",
    maximumFractionDigits: opts.compact ? 1 : 0,
  });
  // Normalize ICU-version drift to the charter's §4.5 shape (`€4.7M`, `€950K`):
  // uppercase compact suffixes and no trailing ".0", identical on server & client.
  return fmt
    .format(amount)
    .replace(/\.0(?=[a-z]*$)/i, "")
    .replace(/(bn|tn|[km])$/, (s) => COMPACT_SUFFIX[s] ?? s);
}

export function formatNumber(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return "—";
  return new Intl.NumberFormat("en-GB").format(n);
}

/** Range per ux charter §4.5: en dash, no spaces — `€0.9M–€1.6M`. */
export function formatMoneyRange(
  low: number | null | undefined,
  high: number | null | undefined,
  currency = "EUR",
): string {
  if (low === null || low === undefined || high === null || high === undefined) return "—";
  return `${formatMoney(low, currency)}–${formatMoney(high, currency)}`;
}

/**
 * EUR-approximate money: values converted from another currency carry the
 * `≈` prefix (ux charter §4.5); native-EUR values render plain.
 */
export function formatApproxEur(amount: number | null | undefined, originalCurrency = "EUR"): string {
  if (amount === null || amount === undefined || Number.isNaN(amount)) return "—";
  const approx = originalCurrency.toUpperCase() !== "EUR" ? "≈" : "";
  return `${approx}${formatMoney(amount)}`;
}

/** Percentage with one decimal (ux charter §4.5): `19.6%`; signed for deltas. */
export function formatPercent(
  ratio: number | null | undefined,
  opts: { signed?: boolean; suffix?: string } = {},
): string {
  if (ratio === null || ratio === undefined || Number.isNaN(ratio)) return "—";
  const pct = ratio * 100;
  const sign = opts.signed && pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(1)}%${opts.suffix ?? ""}`;
}

/**
 * Age bracket for officer rendering (U10 personal-data minimization): the
 * screener shows brackets, never exact ages, e.g. 63 → "60–64".
 */
export function ageBracket(age: number | null | undefined): string {
  if (age === null || age === undefined || Number.isNaN(age) || age < 0) return "—";
  if (age < 30) return "under 30";
  if (age >= 80) return "80+";
  const lo = Math.floor(age / 5) * 5;
  return `${lo}–${lo + 4}`;
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-GB", { year: "numeric", month: "short", day: "numeric" });
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-GB", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return "—";
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return iso;
  const s = Math.floor((Date.now() - then) / 1000);
  if (s < 60) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}d ago`;
  const mo = Math.floor(d / 30);
  if (mo < 12) return `${mo}mo ago`;
  return `${Math.floor(mo / 12)}y ago`;
}

const COUNTRY_NAMES: Record<string, string> = {
  NO: "Norway",
  FR: "France",
  DE: "Germany",
  AT: "Austria",
  CH: "Switzerland",
  DK: "Denmark",
  SE: "Sweden",
  FI: "Finland",
  NL: "Netherlands",
  BE: "Belgium",
  IT: "Italy",
  ES: "Spain",
  PL: "Poland",
  CZ: "Czechia",
  GB: "United Kingdom",
  US: "United States",
  LU: "Luxembourg",
  IE: "Ireland",
  PT: "Portugal",
};

export function countryName(iso2: string): string {
  return COUNTRY_NAMES[iso2.toUpperCase()] ?? iso2.toUpperCase();
}

export function countryFlag(iso2: string): string {
  const code = iso2.toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) return "🏳️";
  return String.fromCodePoint(...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}

/**
 * Approximate age from a birth year (mid-year assumption). We deliberately
 * never store or accept fuller birth dates — GDPR minimization (F7).
 */
export function ageFromBirthYear(birthYear: number | undefined, at = new Date()): number | undefined {
  if (birthYear === undefined || birthYear < 1900 || birthYear > at.getUTCFullYear()) return undefined;
  const dob = Date.UTC(birthYear, 6, 1);
  const diff = at.getTime() - dob;
  if (diff <= 0) return undefined;
  return Math.floor(diff / (365.25 * 24 * 3600 * 1000));
}

/** Truncate any source birth-date granularity ("1968-05-04", "1968") to the year. */
export function birthYearFrom(raw: string | undefined): number | undefined {
  const m = raw?.match(/^(\d{4})/);
  if (!m) return undefined;
  const year = Number(m[1]);
  return year >= 1900 && year <= new Date().getUTCFullYear() ? year : undefined;
}

export function yearsSince(iso: string | undefined, at = new Date()): number | undefined {
  if (!iso) return undefined;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return undefined;
  return Math.max(0, Math.floor((at.getTime() - d.getTime()) / (365.25 * 24 * 3600 * 1000)));
}

export function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}
