/**
 * Conservative company-name entity matching (P1-06).
 *
 * Used to attribute external records (EPO patent applicants) to ingested
 * companies. The contract is framework fact-ownership: NO false positives —
 * a wrong attribution poisons scores — so matching is exact equality of
 * normalized names plus country, never fuzzy. Prefer unmatched over
 * fuzzy-matched.
 *
 * Normalization mirrors what patent registers do to applicant strings
 * (Lucene ASCII folding at the EPO: "Lonevåg" is indexed as "lonevag"):
 * lowercase, fold diacritics/ligatures, drop punctuation, strip leading and
 * trailing legal-form tokens (AS, ApS, SARL, GmbH, ...).
 */

/** Explicit folds for letters NFD does not decompose. */
const LETTER_FOLDS: Record<string, string> = {
  ø: "o",
  æ: "ae",
  œ: "oe",
  ß: "ss",
  đ: "d",
  ð: "d",
  þ: "th",
  ł: "l",
};

/** Legal-form tokens stripped from the ends of a normalized name (NO/DK/FR/DACH). */
const LEGAL_FORM_TOKENS = new Set([
  // Norway
  "as", "asa", "ans", "da", "enk", "nuf", "ba",
  // Denmark ("a/s", "k/s", "i/s", "p/s" collapse to these before tokenizing)
  "aps", "is", "ivs", "ks", "ps", "amba", "smba",
  // France
  "sarl", "sas", "sasu", "sa", "sca", "sci", "scm", "scop", "scp", "snc", "eurl", "eirl", "ei",
  // DACH + generic ("mbh" covers "… Gesellschaft mbH" / "… gesellschaft mbh")
  "gmbh", "mbh", "ag", "kg", "kgaa", "ug", "ohg", "ek", "co", "ltd", "inc", "bv", "ab", "oy", "srl", "se", "sarlu",
]);

export function foldAscii(input: string): string {
  return input
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[øæœßđðþł]/g, (ch) => LETTER_FOLDS[ch] ?? ch);
}

/**
 * Normalize a company name for exact-equality matching:
 * "Lonevåg Beslagfabrikk A/S" and "LONEVAG BESLAGFABRIKK AS" both become
 * "lonevag beslagfabrikk".
 */
export function normalizeCompanyName(name: string): string {
  const folded = foldAscii(name)
    // "a/s", "k/s", "i/s", "p/s" are one legal-form token, not two words
    .replace(/\b([a-z])\/([a-z])\b/g, "$1$2")
    // German spelled-out GmbH variants collapse to the same token
    .replace(/\bgesellschaft mit beschrankter haftung\b/g, "gmbh")
    .replace(/\bgesellschaft m\.?b\.?h\.?(\s|$)/g, "gmbh$1")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  const tokens = folded.split(" ").filter(Boolean);
  while (tokens.length > 1 && LEGAL_FORM_TOKENS.has(tokens[tokens.length - 1])) tokens.pop();
  while (tokens.length > 1 && LEGAL_FORM_TOKENS.has(tokens[0])) tokens.shift();
  return tokens.join(" ");
}

/**
 * Is a normalized name distinctive enough for name+country matching?
 * Single short tokens ("nord", "bygg") collide across unrelated firms — we
 * refuse to match those at all rather than risk a false positive. A refused
 * name means the patent factor stays UNKNOWN, never "observed absence".
 */
export function isNameSafeForEntityMatch(normalized: string): boolean {
  if (normalized.length < 5) return false;
  const tokens = normalized.split(" ").filter(Boolean);
  if (tokens.length >= 2) return true;
  return normalized.length >= 5 && !LEGAL_FORM_TOKENS.has(normalized);
}
