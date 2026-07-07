import {
  DEFAULT_STATE,
  EMPLOYEE_BANDS,
  OWNER_AGE_BANDS,
  PROFIT_BANDS,
  SCREENER_STATUSES,
  TIERS,
  parseScreenerParams,
  serializeScreenerParams,
  type ScreenerSortId,
  type ScreenerState,
} from "./screener-params";
import type { Tier } from "./types";

/**
 * Assistant UX helpers (roadmap R-09). Pure, dependency-light module shared
 * by the assistant panel, the /api/assistant routes and tests: question
 * composition (page context + multi-turn blocks), the ndjson stream protocol
 * over the agent runtime's AgentEvent generator, and the mapping from the
 * agent's screen_companies tool arguments back to a screener URL (ux charter
 * §3 S6 — the URL stays the source of truth when the agent authors filters).
 */

// -------------------------------------------------------------- page context

/** What the user is looking at, sent with every assistant message. */
export interface AssistantPageContext {
  /** Current pathname, e.g. "/companies/12". */
  route: string;
  /** Present on company-profile pages. */
  companyId?: number;
  /** Serialized screener state (searchParams string) on /screener. */
  screenerState?: string;
  /** Extra human-readable hint, e.g. "pipeline board" or a company name. */
  note?: string;
}

const CONTEXT_OPEN = "--- Page context (auto-attached; what the user is viewing now) ---";
const CONTEXT_CLOSE = "--- End page context ---";
const HISTORY_OPEN = "--- Conversation so far (context only; answer the newest message above) ---";
const HISTORY_CLOSE = "--- End conversation ---";

export interface AssistantHistoryEntry {
  role: "user" | "assistant";
  text: string;
}

function truncate(text: string, max: number): string {
  const t = text.trim();
  return t.length <= max ? t : `${t.slice(0, max - 1)}…`;
}

/** One line per turn; newlines flattened so blocks stay line-parseable. */
function historyLine(entry: AssistantHistoryEntry): string {
  const label = entry.role === "user" ? "User" : "Assistant";
  return `${label}: ${truncate(entry.text.replace(/\s+/g, " "), 500)}`;
}

/**
 * Compose the question string sent to runAgent. The user's message comes
 * first (the deterministic fallback parses line-wise, so it stays clean);
 * context and history follow in clearly delimited blocks. History is only
 * included when the caller asks for it (the panel includes it on live-LLM
 * runs only — the deterministic parser would re-detect old action intents).
 */
export function composeAssistantQuestion(
  message: string,
  opts: { context?: AssistantPageContext; history?: AssistantHistoryEntry[] } = {},
): string {
  const parts: string[] = [message.trim()];

  if (opts.context) {
    const c = opts.context;
    const lines = [CONTEXT_OPEN, `route: ${c.route}`];
    if (c.companyId !== undefined) lines.push(`company id: ${c.companyId}`);
    if (c.screenerState) lines.push(`screener filters: ${c.screenerState}`);
    if (c.note) lines.push(`note: ${truncate(c.note.replace(/\s+/g, " "), 200)}`);
    lines.push(CONTEXT_CLOSE);
    parts.push(lines.join("\n"));
  }

  if (opts.history && opts.history.length > 0) {
    const recent = opts.history.slice(-8).map(historyLine);
    parts.push([HISTORY_OPEN, ...recent, HISTORY_CLOSE].join("\n"));
  }

  return parts.join("\n\n");
}

/** The user-visible part of a stored run question (blocks stripped). */
export function stripAssistantBlocks(question: string): string {
  const cut = (text: string, marker: string) => {
    const i = text.indexOf(marker);
    return i === -1 ? text : text.slice(0, i);
  };
  return cut(cut(question, CONTEXT_OPEN), HISTORY_OPEN).trim();
}

// ------------------------------------------------------------ ndjson stream

/**
 * Wire protocol of POST /api/assistant: one JSON-encoded AgentEvent per
 * line (ndjson). Line-delimited so the client can parse partial chunks.
 */
export function encodeAssistantEvent(event: unknown): string {
  return `${JSON.stringify(event)}\n`;
}

/**
 * Incremental ndjson decoder. Feed raw chunks; complete lines come back as
 * parsed objects, the trailing partial line stays buffered in `rest`.
 * Malformed lines are skipped (never fatal — the stream may be cut mid-write).
 */
export function parseNdjsonChunk(
  buffered: string,
  chunk: string,
): { events: unknown[]; rest: string } {
  const text = buffered + chunk;
  const lines = text.split("\n");
  const rest = lines.pop() ?? "";
  const events: unknown[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      events.push(JSON.parse(trimmed));
    } catch {
      // Partial or corrupt line — skip rather than kill the stream.
    }
  }
  return { events, rest };
}

// --------------------------------------- screen args → screener URL (S6)

function strArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

function finiteNum(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

/**
 * Map the agent's screen_companies tool arguments (as they appear on
 * tool_call events) onto the canonical screener URL state. Tolerant by
 * design: unknown fields are ignored and every value is re-validated by a
 * parse→serialize round trip, so a malformed model call can never produce a
 * broken URL. Returns null when the args carry nothing the screener can use.
 */
export function screenerHrefFromScreenArgs(args: Record<string, unknown>): string | null {
  const statusIds = SCREENER_STATUSES.map((s) => s.id);
  const state: ScreenerState = {
    ...DEFAULT_STATE,
    thesis: finiteNum(args.thesisId),
    q: typeof args.q === "string" ? args.q : "",
    countries: strArray(args.countries)
      .map((c) => c.toUpperCase())
      .filter((c) => /^[A-Z]{2}$/.test(c)),
    sectors: strArray(args.sectors).filter((s) => /^\d{2}$/.test(s)),
    statuses: strArray(args.statuses).filter((s) => statusIds.includes(s)),
    tiers: strArray(args.tiers)
      .map((t) => t.toUpperCase())
      .filter((t): t is Tier => (TIERS as string[]).includes(t)),
    scoreMin: finiteNum(args.scoreMin),
    scoreMax: finiteNum(args.scoreMax),
    dcMin: finiteNum(args.dcMin),
    dcMax: finiteNum(args.dcMax),
    profitBands: strArray(args.profitBands).filter((b) => PROFIT_BANDS.some((x) => x.id === b)),
    ownerAgeBands: strArray(args.ownerAgeBands).filter((b) =>
      OWNER_AGE_BANDS.some((x) => x.id === b),
    ),
    empBands: strArray(args.empBands).filter((b) => EMPLOYEE_BANDS.some((x) => x.id === b)),
    sort: typeof args.sort === "string" ? (args.sort as ScreenerSortId) : DEFAULT_STATE.sort,
    dir: args.dir === "asc" || args.dir === "desc" ? args.dir : DEFAULT_STATE.dir,
  };
  // Canonicalize through the S6 contract — drops anything malformed.
  const normalized = parseScreenerParams(serializeScreenerParams(state));
  const sp = serializeScreenerParams(normalized);
  const query = sp.toString();
  if (!query) return null;
  return `/screener?${query}`;
}

/** True when a tool call is the screener tool (drives the "apply" affordance). */
export function isScreenTool(tool: string): boolean {
  return tool === "screen_companies";
}

// -------------------------------------------------------- open-panel event

/** Anything can open the assistant without prop drilling (sidebar, palette, inline affordances). */
export const OPEN_ASSISTANT_EVENT = "dealdigga:open-assistant";

export interface OpenAssistantDetail {
  /** Pre-seed the input with this prompt. */
  prompt?: string;
  /** Send the prompt immediately (inline affordances). */
  send?: boolean;
  /**
   * "screen" = the message asks the agent to author screener filters; on
   * completion the panel navigates to the resulting URL state (R-09 DoD).
   */
  mode?: "chat" | "screen";
}

export function openAssistant(detail: OpenAssistantDetail = {}): void {
  window.dispatchEvent(new CustomEvent(OPEN_ASSISTANT_EVENT, { detail }));
}

// ------------------------------------------------------- activity broadcast

/**
 * R-13 global research indicator: the chat containers broadcast whether a
 * run (or a confirmed action) is in flight; the sidebar pulses while one is.
 * Window events, like OPEN_ASSISTANT_EVENT — no prop drilling through the
 * layout.
 */
export const ASSISTANT_ACTIVITY_EVENT = "dealdigga:assistant-activity";

export interface AssistantActivityDetail {
  active: boolean;
}

export function broadcastAssistantActivity(detail: AssistantActivityDetail): void {
  window.dispatchEvent(new CustomEvent(ASSISTANT_ACTIVITY_EVENT, { detail }));
}

// ------------------------------------------------------------ seed prompts

/**
 * Inline-affordance prompts (R-09 DoD 3). Phrasing is deliberately
 * fallback-friendly: the company name leads, so the deterministic parser's
 * keyword screen still lands on the right record with no LLM key.
 */
export const assistantPrompts = {
  explainScore(companyName: string, thesisName?: string | null): string {
    return `${companyName} — explain this company's DealScore${
      thesisName ? ` under the "${thesisName}" buy-box` : ""
    }: which factors, gates and caps drive it, and what data is missing?`;
  },
  summarizeCompany(companyName: string): string {
    return `${companyName} — summarize what we know about this company from stored data: identity, financial picture, leadership, score and open questions.`;
  },
  draftOwnerLetter(companyName: string): string {
    return `Draft an owner letter for ${companyName}`;
  },
  triageAlerts(): string {
    return "Triage my unread watchtower alerts: group them by urgency, name the companies affected, and suggest what to do about each group.";
  },
  screenFromText(text: string): string {
    return `Screen the universe for: ${text.trim()}`;
  },
  /**
   * R-11 discovery seed. "Find new companies" is the phrase the deterministic
   * fallback detects as a live-discovery intent; criteria text is parsed for
   * country / NACE industry / head-count filters.
   */
  discoverCompanies(criteria?: string): string {
    return `Find new companies in the live registries: ${criteria?.trim() ?? ""}`;
  },
  /**
   * R-11 ingest affordance on live candidate cards. The exact shape
   * "Ingest NAME [KEY] (CC) from SOURCE" is what the deterministic fallback
   * parses into a confirmation-gated ingest_company proposal.
   */
  ingestCandidate(c: { name: string; registryKey: string; country: string; source: string }): string {
    return `Ingest ${c.name} [${c.registryKey}] (${c.country}) from ${c.source}`;
  },
};
