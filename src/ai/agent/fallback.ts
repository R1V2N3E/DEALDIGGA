import { deterministicParseQuery, type ParsedQuery } from "../features";
import {
  EMPLOYEE_BANDS,
  OWNER_AGE_BANDS,
  PROFIT_BANDS,
  type Band,
} from "@/lib/screener-params";
import type { DiscoverArgs, ScreenArgs } from "./tools";
import type { EvidenceRef, ProposedAction } from "./types";

/**
 * Deterministic analyst path (R-08, ai-quality charter P6/§5.5): with no LLM
 * key the agent still answers — it parses the request with the existing
 * deterministic NL parser, executes the relevant READ tools, and returns
 * grounded facts plus suggested (never executed) actions. Pure planning and
 * composition helpers; the runtime executes the tools.
 */

// ------------------------------------------------------------------ intents

export type FallbackIntent =
  | { tool: "add_to_pipeline"; companyName: string }
  | { tool: "set_watch"; companyName: string; watch: boolean }
  | { tool: "generate_dossier"; companyName: string }
  | { tool: "draft_owner_letter"; companyName: string }
  | { tool: "run_scan" }
  /** R-08b: "research company X" — db lookup, then live registry search. */
  | { tool: "research_company"; companyName: string }
  /** R-11: "find new companies …" — live criteria discovery. */
  | { tool: "discover_companies" }
  /** R-11: "Ingest NAME [KEY] (CC) from SOURCE" — candidate-card affordance. */
  | { tool: "ingest_candidate"; name: string; registryKey: string; country: string; source: string };

const NAME_STOP = /["'.?!]+$/;

function cleanName(raw: string): string {
  return raw.trim().replace(NAME_STOP, "").trim();
}

/** Conservative action-intent detection; unmatched requests propose nothing. */
export function detectIntents(question: string): FallbackIntent[] {
  const intents: FallbackIntent[] = [];
  const q = question.trim();

  const add = q.match(/\badd\s+(.+?)\s+to\s+(?:the\s+|my\s+)?pipeline\b/i);
  if (add) intents.push({ tool: "add_to_pipeline", companyName: cleanName(add[1]) });

  const unwatch = q.match(/\bunwatch\s+(.+)/i);
  const watch = q.match(/\b(?:watch|start watching)\s+(.+)/i);
  if (unwatch) intents.push({ tool: "set_watch", companyName: cleanName(unwatch[1]), watch: false });
  else if (watch && !/\bwatchtower\b/i.test(watch[1])) {
    intents.push({ tool: "set_watch", companyName: cleanName(watch[1]), watch: true });
  }

  const dossier = q.match(/\bdossier\s+(?:for|on|about)\s+(.+)/i);
  if (dossier) intents.push({ tool: "generate_dossier", companyName: cleanName(dossier[1]) });

  const letter = q.match(/\b(?:letter|outreach)\s+(?:for|to)\s+(.+)/i);
  if (/\b(draft|write|prepare|compose)\b/i.test(q) && letter) {
    intents.push({ tool: "draft_owner_letter", companyName: cleanName(letter[1]) });
  }

  if (/\brun\s+(?:a\s+)?scan\b|\bstart\s+(?:a\s+)?scan\b|\bscan\s+(?:the\s+)?regist/i.test(q)) {
    intents.push({ tool: "run_scan" });
  }

  // R-11 candidate-card ingest affordance: the exact prompt shape emitted
  // by assistantPrompts.ingestCandidate.
  const ingest = q.match(/\bingest\s+(.+?)\s*\[([^\]\s]+)\]\s*\(([A-Za-z]{2})\)\s*from\s+([\w-]+)/i);
  if (ingest) {
    intents.push({
      tool: "ingest_candidate",
      name: cleanName(ingest[1]),
      registryKey: ingest[2],
      country: ingest[3].toUpperCase(),
      source: ingest[4].toLowerCase(),
    });
  }

  // R-11 live discovery — must be detected before the generic research
  // pattern ("find X in the registries") so "find new companies …" becomes
  // a criteria discovery, not a name lookup for "new companies".
  const discovery =
    /\b(?:find|discover|search\s+for|look\s+for)\s+(?:some\s+)?new\s+(?:companies|targets|candidates)\b/i.test(q) ||
    /\bdiscover\s+(?:companies|targets|candidates)\b/i.test(q) ||
    /\bsearch\s+(?:the\s+)?regist(?:ries|ers)\s+live\b/i.test(q) ||
    /\blive\s+(?:registry\s+)?(?:search|discovery)\b/i.test(q);
  if (discovery && intents.length === 0) intents.push({ tool: "discover_companies" });

  const research =
    q.match(/\bresearch\s+(?:this\s+)?(?:new\s+)?(?:company\s+)?(.+)/i) ??
    q.match(/\b(?:look\s*up|find)\s+(.+?)\s+in\s+the\s+regist(?:ry|ries|ers)\b/i);
  if (research && intents.length === 0) {
    const name = cleanName(research[1]);
    if (name.length >= 2) intents.push({ tool: "research_company", companyName: name });
  }
  return intents;
}

// ---------------------------------------------------------------- screening

/** Band ids overlapping the closed query range [min, max] (band = [min, max)). */
function overlappingBands(bands: Band[], min?: number, max?: number): string[] {
  if (min === undefined && max === undefined) return [];
  return bands
    .filter((b) => b.id !== "unknown")
    .filter(
      (b) =>
        (b.max === undefined || min === undefined || b.max > min) &&
        (b.min === undefined || max === undefined || b.min <= max),
    )
    .map((b) => b.id);
}

export interface FallbackPlan {
  parsed: ParsedQuery;
  /** Undefined when the question is a pure action request with no screen ask. */
  screenArgs?: ScreenArgs;
  /** Set when a discover_companies intent was detected (R-11). */
  discoverArgs?: DiscoverArgs;
  intents: FallbackIntent[];
  /** Filters that could not be expressed and were dropped (stated honestly). */
  dropped: string[];
}

/** Discovery criteria from the parsed query, restricted to valid facets. */
export function discoverArgsFromParsed(parsed: ParsedQuery): DiscoverArgs {
  const args: DiscoverArgs = { limit: 10 };
  if (parsed.countries?.length) args.countries = parsed.countries;
  const nace = parsed.naceCodes?.filter((c) => /^\d{2}(\.\d{1,3})?$/.test(c));
  if (nace?.length) args.nace = [...new Set(nace)].slice(0, 6);
  if (parsed.employeesMin !== undefined) args.employeesMin = parsed.employeesMin;
  if (parsed.employeesMax !== undefined) args.employeesMax = parsed.employeesMax;
  return args;
}

export function planFallback(question: string): FallbackPlan {
  const parsed = deterministicParseQuery(question);
  const intents = detectIntents(question);
  const dropped: string[] = [];

  const args: ScreenArgs = { limit: 10 };
  let hasFilter = false;
  if (parsed.countries?.length) {
    args.countries = parsed.countries;
    hasFilter = true;
  }
  if (parsed.naceCodes?.length) {
    const divisions = [...new Set(parsed.naceCodes.map((c) => c.replace(/\D/g, "").slice(0, 2)).filter((d) => d.length === 2))];
    if (divisions.length > 0) {
      args.sectors = divisions;
      hasFilter = true;
    }
  }
  const profitBands = overlappingBands(PROFIT_BANDS, parsed.profitMinEur, parsed.profitMaxEur);
  if (profitBands.length > 0) {
    args.profitBands = profitBands;
    hasFilter = true;
  } else if (parsed.profitMinEur !== undefined || parsed.profitMaxEur !== undefined) {
    dropped.push("profit range (no matching band)");
  }
  const empBands = overlappingBands(EMPLOYEE_BANDS, parsed.employeesMin, parsed.employeesMax);
  if (empBands.length > 0) {
    args.empBands = empBands;
    hasFilter = true;
  } else if (parsed.employeesMin !== undefined || parsed.employeesMax !== undefined) {
    dropped.push("employee range (no matching band)");
  }
  const ageBands = overlappingBands(OWNER_AGE_BANDS, parsed.ownerAgeMin, undefined);
  if (parsed.ownerAgeMin !== undefined && ageBands.length > 0) {
    args.ownerAgeBands = ageBands;
    hasFilter = true;
  }
  if (!hasFilter && parsed.keywords?.length && intents.length === 0) {
    args.q = parsed.keywords[0];
    hasFilter = true;
    dropped.push(`keywords beyond "${parsed.keywords[0]}" (name match only)`);
  }

  // A pure action request ("add X to pipeline") needs no universe screen.
  // A discovery ask with filters still screens locally so the answer can
  // contrast "N in your database" against the live candidates.
  const wantsDiscovery = intents.some((i) => i.tool === "discover_companies");
  const screenArgs = hasFilter || intents.length === 0 ? args : undefined;
  return {
    parsed,
    screenArgs,
    discoverArgs: wantsDiscovery ? discoverArgsFromParsed(parsed) : undefined,
    intents,
    dropped,
  };
}

/** Human rendering of the executed structured query (charter §2.5). */
export function renderExecutedFilters(args: ScreenArgs): string {
  const parts: string[] = [];
  if (args.q) parts.push(`name contains "${args.q}"`);
  if (args.countries?.length) parts.push(`countries: ${args.countries.join(", ")}`);
  if (args.sectors?.length) parts.push(`NACE divisions: ${args.sectors.join(", ")}`);
  if (args.profitBands?.length) {
    const labels = PROFIT_BANDS.filter((b) => args.profitBands?.includes(b.id)).map((b) => b.label);
    parts.push(`profit bands: ${labels.join(" / ")}`);
  }
  if (args.empBands?.length) {
    const labels = EMPLOYEE_BANDS.filter((b) => args.empBands?.includes(b.id)).map((b) => b.label);
    parts.push(`employees: ${labels.join(" / ")}`);
  }
  if (args.ownerAgeBands?.length) {
    const labels = OWNER_AGE_BANDS.filter((b) => args.ownerAgeBands?.includes(b.id)).map((b) => b.label);
    parts.push(`owner age: ${labels.join(" / ")}`);
  }
  return parts.length > 0 ? parts.join(" · ") : "no filters (full universe, ranked first)";
}

// ------------------------------------------------------------------ answer

export interface ScreenRowView {
  companyId: number;
  registryKey: string;
  name: string;
  country: string;
  city?: string;
  industry?: string;
  status: string;
  dealScore?: number;
  tier?: string;
  dataConfidence?: number;
  profitEur?: number;
  profitBasis?: string;
  ownerAge?: number;
  pipelineStage?: string;
}

/** Compact registry_search candidate as rendered in the fallback answer. */
export interface RegistryCandidateView {
  source: string;
  registryKey: string;
  name: string;
  country: string;
  city?: string;
  status?: string;
  industry?: string;
  sizeHint?: string;
  alreadyIngestedCompanyId?: number;
}

export interface FallbackAnswerParts {
  plan: FallbackPlan;
  screen?: { total: number; rows: ScreenRowView[] };
  /** Live registry search results for a research intent (R-08b). */
  registry?: {
    name: string;
    candidates: RegistryCandidateView[];
    /** Human lines for sources that could not be searched (budget etc.). */
    unavailable: string[];
  };
  /** Live criteria-discovery results (R-11). */
  discovery?: {
    /** Human rendering of the executed criteria. */
    criteria: string;
    candidates: RegistryCandidateView[];
    /** Human lines for searched sources with their honest counts. */
    searched: string[];
    /** Human lines for skipped sources with their reasons. */
    skipped: string[];
  };
  proposals: ProposedAction[];
  /** Informational lines (e.g. "already ingested as …"). */
  notes: string[];
  /** Notes about intents that could not become proposals (ambiguity etc.). */
  refusals: string[];
  evidence: EvidenceRef[];
}

function money(n: number): string {
  if (Math.abs(n) >= 1_000_000) return `€${(n / 1_000_000).toFixed(1)}M`;
  if (Math.abs(n) >= 1_000) return `€${Math.round(n / 1_000)}K`;
  return `€${Math.round(n)}`;
}

export function composeFallbackAnswer(parts: FallbackAnswerParts): string {
  const lines: string[] = [];
  const { plan, screen } = parts;

  if (screen && plan.screenArgs) {
    lines.push(plan.parsed.interpretation);
    lines.push(`Executed screener query: ${renderExecutedFilters(plan.screenArgs)}.`);
    if (plan.dropped.length > 0) lines.push(`Not mapped: ${plan.dropped.join("; ")}.`);
    lines.push("");
    if (screen.total === 0) {
      lines.push("No matching records in the ingested universe.");
    } else {
      lines.push(`${screen.total} matching compan${screen.total === 1 ? "y" : "ies"} (showing ${screen.rows.length}):`);
      screen.rows.forEach((r, i) => {
        const bits: string[] = [];
        if (r.dealScore !== undefined) {
          bits.push(`DealScore ${r.dealScore}${r.tier ? ` (Tier ${r.tier})` : ""}`);
        }
        bits.push(`status ${r.status}`);
        if (r.dataConfidence !== undefined) bits.push(`DC ${r.dataConfidence.toFixed(2)}`);
        if (r.profitEur !== undefined && r.profitEur !== null) {
          bits.push(`profit ${money(r.profitEur)}${r.profitBasis ? ` (${r.profitBasis})` : ""}`);
        }
        if (r.ownerAge !== undefined && r.ownerAge !== null) bits.push(`oldest officer ~${r.ownerAge}`);
        if (r.pipelineStage) bits.push(`pipeline: ${r.pipelineStage}`);
        lines.push(
          `${i + 1}. ${r.name} [${r.registryKey}] — ${[r.city, r.country].filter(Boolean).join(", ")}${
            r.industry ? ` · ${r.industry}` : ""
          } — ${bits.join(", ")}`,
        );
      });
    }
    // R-11: bias towards live discovery when the local universe is thin.
    if (screen.total < 5 && !parts.discovery) {
      lines.push(
        `Only ${screen.total} match${screen.total === 1 ? "" : "es"} in your database — say "find new companies" with your criteria and I will search the public registries live (brreg NO, recherche-entreprises FR, GLEIF).`,
      );
    }
    lines.push("");
  }

  if (parts.registry) {
    const { name, candidates, unavailable } = parts.registry;
    lines.push(`Live registry search for "${name}":`);
    if (candidates.length === 0) {
      lines.push("No registry candidates found — the searched registries returned nothing for this name.");
    } else {
      candidates.forEach((c, i) => {
        const place = [c.city, c.country].filter(Boolean).join(", ");
        lines.push(
          `${i + 1}. ${c.name} [${c.registryKey}] — ${place || c.country} · ${c.source}` +
            `${c.status ? ` · ${c.status}` : ""}` +
            `${c.alreadyIngestedCompanyId !== undefined ? " — already in the database" : ""}`,
        );
      });
    }
    for (const u of unavailable) lines.push(`Not searched: ${u}`);
    lines.push("");
  }

  if (parts.discovery) {
    const { criteria, candidates, searched, skipped } = parts.discovery;
    const fresh = candidates.filter((c) => c.alreadyIngestedCompanyId === undefined).length;
    lines.push(`Live registry discovery (${criteria}):`);
    if (candidates.length === 0) {
      lines.push("No candidates — the searched registries returned nothing for these criteria.");
    } else {
      lines.push(`${candidates.length} candidate${candidates.length === 1 ? "" : "s"}, ${fresh} new:`);
      candidates.forEach((c, i) => {
        const place = [c.city, c.country].filter(Boolean).join(", ");
        lines.push(
          `${i + 1}. ${c.name} [${c.registryKey}] — ${place || c.country} · ${c.source}` +
            `${c.industry ? ` · ${c.industry}` : ""}` +
            `${c.sizeHint ? ` · ${c.sizeHint}` : ""}` +
            `${c.alreadyIngestedCompanyId !== undefined ? " — already in the database" : " — NEW"}`,
        );
      });
    }
    if (searched.length > 0) lines.push(`Searched live: ${searched.join("; ")}.`);
    for (const s of skipped) lines.push(`Skipped: ${s}`);
    lines.push("");
  }

  for (const n of parts.notes) lines.push(n);
  if (parts.notes.length > 0) lines.push("");

  if (parts.proposals.length > 0) {
    lines.push("Suggested actions (not executed — each needs your confirmation):");
    for (const p of parts.proposals) lines.push(`- ${p.summary}${p.requiresReason ? " (reason required)" : ""}`);
    lines.push("");
  }
  for (const r of parts.refusals) lines.push(r);
  if (parts.refusals.length > 0) lines.push("");

  lines.push("— Generated from structured data without AI analysis (no LLM key configured).");
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
