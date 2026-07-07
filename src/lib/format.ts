/** Formatting + small geo helpers shared by UI and AI fallback content. */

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
  return fmt.format(amount);
}

export function formatNumber(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return "—";
  return new Intl.NumberFormat("en-GB").format(n);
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

/** Parse "1968", "1968-05", "1968-05-04" into an approximate age in years. */
export function ageFromBirthDate(birthDate: string | undefined, at = new Date()): number | undefined {
  if (!birthDate) return undefined;
  const m = birthDate.match(/^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/);
  if (!m) return undefined;
  const year = Number(m[1]);
  const month = m[2] ? Number(m[2]) - 1 : 6;
  const day = m[3] ? Number(m[3]) : 15;
  const dob = new Date(Date.UTC(year, month, day));
  const diff = at.getTime() - dob.getTime();
  if (diff <= 0) return undefined;
  return Math.floor(diff / (365.25 * 24 * 3600 * 1000));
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
