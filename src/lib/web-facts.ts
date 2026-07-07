/**
 * Display mapping for website-enrichment facts (R-04 scope 3).
 *
 * Web signals are stored as one row per (company, signal key) with a compact
 * value (ladder class or JSON — shapes documented in
 * src/connectors/webscan-extract.ts) plus {url, snippet}[] grounding
 * evidence. This module turns a stored row into a render model without
 * interpreting beyond what was extracted. Unknown future keys and value
 * shapes (the enrichment wave may add signal types) render generically —
 * never dropped, never crashing.
 */

export interface WebFactDisplay {
  key: string;
  label: string;
  /** Primary rendered value line. */
  text: string;
  /** Optional itemized values (certifications, signal lists). */
  items?: string[];
  /**
   * "observed-absent": the scan ran and explicitly found nothing — evidence
   * of absence, rendered muted but never hidden (ux charter U9).
   */
  absent: boolean;
  /** Crawl-meta rows describe the scan itself, not a company fact. */
  meta?: boolean;
}

const KEY_LABELS: Record<string, string> = {
  crawl: "Scan coverage",
  revenue_model: "Revenue model",
  product_offering: "Product offering",
  qualification_barriers: "Customer qualification barriers",
  installed_base: "Installed base / aftermarket",
  contract_visibility: "Contract visibility",
  certifications: "Certifications (claimed)",
  rnd_signals: "R&D signals",
  authority_signals: "External recognition",
  leadership_claims: "Leadership claims (self-published)",
  hiring: "Hiring & apprenticeships",
  engineering_roles: "Engineering role mentions",
  digital_channel: "Digital sales channel",
  export_orientation: "Export orientation",
  founding_year_claim: "Founding year (self-published)",
  officers_corroborated: "Officers corroborated on site",
};

/** "qualification_barriers" → "Qualification barriers" (unknown-key fallback). */
export function humanizeKey(key: string): string {
  const words = key.replace(/[_-]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function humanizeValue(value: string): string {
  return value.replace(/[_-]+/g, " ").trim();
}

function tryJson(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

const ABSENT_VALUES = new Set(["none_found"]);

export function describeWebFact(key: string, value: string): WebFactDisplay {
  const label = KEY_LABELS[key] ?? humanizeKey(key);
  const base = { key, label, absent: false };

  switch (key) {
    case "crawl": {
      const parsed = tryJson(value) as { pagesFetched?: number; homepageOk?: boolean } | undefined;
      const pages = parsed?.pagesFetched;
      return {
        ...base,
        text:
          pages !== undefined
            ? `${pages} page${pages === 1 ? "" : "s"} crawled (robots.txt respected)`
            : humanizeValue(value),
        meta: true,
      };
    }
    case "certifications": {
      const parsed = tryJson(value) as { names?: string[]; highBarrier?: string[] } | undefined;
      const names = parsed?.names ?? [];
      if (names.length === 0) return { ...base, text: "none found on crawled pages", absent: true };
      const high = new Set(parsed?.highBarrier ?? []);
      return {
        ...base,
        text: `${names.length} claimed — uncorroborated`,
        items: names.map((n) => (high.has(n) ? `${n} (high-barrier)` : n)),
      };
    }
    case "engineering_roles": {
      const parsed = tryJson(value) as { engineering?: number; total?: number } | undefined;
      if (parsed?.engineering !== undefined && parsed?.total !== undefined) {
        return { ...base, text: `${parsed.engineering} of ${parsed.total} role mentions are engineering` };
      }
      return { ...base, text: value };
    }
    case "export_orientation": {
      const parsed = tryJson(value) as { languages?: number; exportSignals?: string[] } | undefined;
      if (parsed) {
        const signals = [...new Set(parsed.exportSignals ?? [])];
        const parts = [
          parsed.languages !== undefined
            ? `${parsed.languages} site language${parsed.languages === 1 ? "" : "s"}`
            : null,
          signals.length > 0 ? `signals: ${signals.join(", ")}` : "no export signals",
        ].filter(Boolean);
        return { ...base, text: parts.join(" · "), absent: signals.length === 0 };
      }
      return { ...base, text: value };
    }
    case "founding_year_claim":
      return { ...base, text: `founded ${value} per the company site` };
    default:
      return genericDisplay(base, value);
  }
}

/** Generic renderer: ladder strings, JSON arrays and objects, unknown shapes. */
function genericDisplay(
  base: { key: string; label: string },
  value: string,
): WebFactDisplay {
  if (ABSENT_VALUES.has(value)) {
    return { ...base, text: "none found on crawled pages", absent: true };
  }
  const parsed = tryJson(value);
  if (Array.isArray(parsed)) {
    const items = parsed.map((v) => String(v));
    if (items.length === 0) return { ...base, text: "none found on crawled pages", absent: true };
    return { ...base, text: `${items.length} found`, items, absent: false };
  }
  if (parsed !== undefined && typeof parsed === "object" && parsed !== null) {
    const pairs = Object.entries(parsed as Record<string, unknown>).map(
      ([k, v]) => `${humanizeKey(k)}: ${Array.isArray(v) ? v.join(", ") : String(v)}`,
    );
    return { ...base, text: pairs.join(" · "), absent: false };
  }
  return { ...base, text: humanizeValue(value), absent: false };
}
