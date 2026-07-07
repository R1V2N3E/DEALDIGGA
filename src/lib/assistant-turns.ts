import type {
  AgentEvent,
  AgentRunRecord,
  EvidenceRef,
  ProposedAction,
  ToolDisplay,
} from "@/ai/agent";
import { stripAssistantBlocks } from "./assistant";

/**
 * Pure conversation-turn model over the agent runtime's AgentEvent stream
 * (R-10 chat-first refactor). Shared by BOTH assistant containers — the
 * full-page conversation on `/` and the Cmd/Ctrl+J side panel — and by
 * tests. No React, no fetch: containers own transport and rendering.
 */

// ---------------------------------------------------------------- turn model

export interface StepState {
  step: number;
  tool: string;
  args: Record<string, unknown>;
  summary?: string;
  evidence: EvidenceRef[];
  redacted?: string[];
  error?: string;
  /** Structured render payload (R-11), e.g. live registry candidates. */
  display?: ToolDisplay;
  done: boolean;
}

export type TurnStatus = "streaming" | "done" | "error" | "interrupted";

export interface Turn {
  key: string;
  /** User-visible message (context/history blocks stripped). */
  question: string;
  mode: "chat" | "screen";
  runId?: number;
  provider?: string;
  model?: string | null;
  live?: boolean;
  /** Interim model text emitted between tool calls. */
  texts: string[];
  steps: StepState[];
  proposals: ProposedAction[];
  final?: { answer: string; evidence: EvidenceRef[] };
  error?: string;
  status: TurnStatus;
}

export function newTurn(key: string, question: string, mode: "chat" | "screen" = "chat"): Turn {
  return { key, question, mode, texts: [], steps: [], proposals: [], status: "streaming" };
}

/** Fold one streamed AgentEvent into a turn (immutably). */
export function applyEvent(turn: Turn, ev: AgentEvent): Turn {
  switch (ev.type) {
    case "run_started":
      return { ...turn, runId: ev.runId, provider: ev.provider, model: ev.model, live: ev.live };
    case "text":
      return { ...turn, texts: [...turn.texts, ev.text] };
    case "tool_call_started":
      return {
        ...turn,
        steps: [
          ...turn.steps,
          { step: ev.step, tool: ev.tool, args: ev.args, evidence: [], done: false },
        ],
      };
    case "tool_call_finished": {
      const steps = [...turn.steps];
      // Match the most recent unfinished call of this tool (steps can repeat).
      for (let i = steps.length - 1; i >= 0; i--) {
        if (steps[i].tool === ev.tool && !steps[i].done) {
          steps[i] = {
            ...steps[i],
            summary: ev.summary,
            evidence: ev.evidence,
            redacted: ev.redacted,
            error: ev.error,
            display: ev.display,
            done: true,
          };
          return { ...turn, steps };
        }
      }
      // Finished without a matching start (proposals skip the start event).
      steps.push({
        step: ev.step,
        tool: ev.tool,
        args: {},
        summary: ev.summary,
        evidence: ev.evidence,
        redacted: ev.redacted,
        error: ev.error,
        display: ev.display,
        done: true,
      });
      return { ...turn, steps };
    }
    case "proposal":
      return { ...turn, proposals: [...turn.proposals, ev.proposal] };
    case "final": {
      // The runtime streams the model's closing message as a text event AND
      // repeats it as the final answer — drop the duplicate so the answer
      // renders once. Budget-stop answers embed the last text plus a note,
      // hence startsWith rather than strict equality.
      const last = turn.texts[turn.texts.length - 1];
      const texts =
        last !== undefined && ev.answer.startsWith(last) ? turn.texts.slice(0, -1) : turn.texts;
      return {
        ...turn,
        runId: ev.runId,
        texts,
        final: { answer: ev.answer, evidence: ev.evidence },
        proposals: ev.proposals,
        status: "done",
      };
    }
    case "error":
      return { ...turn, runId: ev.runId, error: ev.message, status: "error" };
    default:
      return turn;
  }
}

/** Replay a persisted run (history view) through the same turn renderer. */
export function turnFromRunRecord(run: AgentRunRecord): Turn {
  const texts: string[] = [];
  const steps: StepState[] = [];
  for (const entry of run.transcript) {
    if (entry.type === "assistant") texts.push(entry.text);
    else if (entry.type === "tool") {
      steps.push({
        step: steps.length + 1,
        tool: entry.tool,
        args: entry.args,
        summary: entry.summary,
        evidence: entry.evidence,
        redacted: entry.redacted,
        error: entry.error,
        display: entry.display,
        done: true,
      });
    }
  }
  const answer = texts.length > 0 ? texts[texts.length - 1] : "";
  return {
    key: `run-${run.id}`,
    question: stripAssistantBlocks(run.question),
    mode: "chat",
    runId: run.id,
    provider: run.provider,
    model: run.model,
    live: run.live,
    texts: texts.slice(0, -1),
    steps,
    proposals: run.proposals,
    final: run.status === "done" ? { answer, evidence: [] } : undefined,
    error: run.error ?? undefined,
    status: run.status === "done" ? "done" : run.status === "error" ? "error" : "interrupted",
  };
}

// ------------------------------------------------------------ boot payloads

/** Light run row from GET /api/assistant (history list / recent chats). */
export interface RunListItem {
  id: number;
  startedAt: string;
  finishedAt: string | null;
  status: "running" | "done" | "error";
  question: string;
  provider: string;
  model: string | null;
  live: boolean;
}

/** GET /api/assistant bootstrap payload. */
export interface AssistantBoot {
  runs: RunListItem[];
  tools: { name: string; description: string }[];
  ai: { provider: string; label: string; live: boolean; detail: string };
  sendConfidential: boolean;
}

// ------------------------------------------------------------- tool labels

/** Generic label for any tool id — unknown/future tools render fine (R-08b). */
export function toolLabel(tool: string): string {
  return tool.replace(/[_-]+/g, " ").replace(/^\p{L}/u, (c) => c.toUpperCase());
}

export function toolDescription(
  tool: string,
  tools?: { name: string; description: string }[],
): string | undefined {
  return tools?.find((t) => t.name === tool)?.description;
}

// ------------------------------------------------------------- phase lines

/**
 * R-13: THE single mapping from tool ids to plain-language activity phrases.
 * Everything user-facing that says what the assistant is doing right now —
 * the activity strip, the per-step lines, the grouped read lines — derives
 * from here. Unknown/future tools fall back to their catalog label.
 */

/** Human registry names, keyed by the ISO country the connector covers. */
const REGISTRY_NAMES: Record<string, string> = {
  NO: "the Norwegian business registry",
  FR: "the French business registry",
  DK: "the Danish business registry",
  DE: "the German Handelsregister",
};

/** Plain-language name for what a live tool call is searching. */
export function liveSourcesPhrase(args: Record<string, unknown>): string {
  const countries = Array.isArray(args.countries)
    ? args.countries
        .filter((c): c is string => typeof c === "string")
        .map((c) => c.toUpperCase())
    : [];
  const named = countries.map((c) => REGISTRY_NAMES[c]).filter((n): n is string => Boolean(n));
  if (named.length === 1) return named[0];
  if (named.length === 2 && named.length === countries.length) return `${named[0]} and ${named[1]}`;
  return "the public business registries";
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

/** First "N match(es)" count in a tool result summary, if any. */
function matchCount(summary: string | undefined): number | null {
  const m = /(\d[\d,]*)\s+match/.exec(summary ?? "");
  return m ? Number(m[1].replace(/,/g, "")) : null;
}

const count = (n: number, singular: string, plural = `${singular}s`) =>
  `${n} ${n === 1 ? singular : plural}`;

/**
 * One plain-language line for a step: present progressive while it runs,
 * past tense once done. The strip and the default step rendering both use
 * this — tool ids, args and JSON never reach the user directly.
 */
export function phaseLine(
  step: Pick<StepState, "tool" | "args" | "done" | "summary" | "display" | "error">,
): string {
  const { tool, args, done } = step;
  switch (tool) {
    case "screen_companies":
    case "search_companies": {
      if (!done) return "Searching your company database…";
      const n = matchCount(step.summary);
      return `Checked your database${n !== null ? ` — ${count(n, "match", "matches")}` : ""}`;
    }
    case "get_company_profile":
      return done ? "Read the company profile" : "Reading the company profile…";
    case "list_alerts":
      return done ? "Checked your watchtower alerts" : "Checking your watchtower alerts…";
    case "list_theses":
      return done ? "Read your buy-boxes" : "Reading your buy-boxes…";
    case "list_pipeline":
      return done ? "Checked your pipeline" : "Checking your pipeline…";
    case "registry_search": {
      const name = str(args.name);
      const sources = liveSourcesPhrase(args);
      if (!done) return `Searching ${sources}${name ? ` for "${name}"` : ""}…`;
      const c = step.display?.kind === "registry_candidates" ? step.display.candidates.length : null;
      return `Searched ${sources}${c !== null ? ` — ${count(c, "candidate")}` : ""}`;
    }
    case "discover_companies": {
      const sources = liveSourcesPhrase(args);
      if (!done) return `Searching ${sources} live…`;
      const c = step.display?.kind === "registry_candidates" ? step.display.candidates.length : null;
      return `Searched ${sources}${c !== null ? ` — ${count(c, "candidate")}` : ""}`;
    }
    // ACT tools appear as finished steps when the agent proposes an action;
    // the proposal card is the prominent surface, the line stays honest.
    case "add_to_pipeline":
      return "Proposed a pipeline addition";
    case "move_pipeline_stage":
      return "Proposed a stage move";
    case "set_watch":
      return "Proposed a watchlist change";
    case "generate_dossier":
      return "Proposed writing a dossier";
    case "draft_owner_letter":
      return "Proposed drafting an owner letter";
    case "run_scan":
      return "Proposed a registry scan";
    case "ingest_company":
    case "ingest_companies":
      return "Proposed ingesting into your database";
    default:
      // Unknown/future tools: fall back to their (humanized) catalog label.
      return done ? toolLabel(tool) : `${toolLabel(tool)}…`;
  }
}

/**
 * Phase text while a CONFIRMED action executes (POST /api/assistant/actions
 * is in flight) — "Writing the dossier…", "Scoring against your buy-box…".
 */
export function executingPhrase(tool: string): string {
  switch (tool) {
    case "generate_dossier":
      return "Writing the dossier…";
    case "draft_owner_letter":
      return "Drafting the owner letter…";
    case "ingest_company":
    case "ingest_companies":
      return "Ingesting and scoring against your buy-box…";
    case "run_scan":
      return "Starting the registry scan…";
    case "add_to_pipeline":
      return "Adding to your pipeline…";
    case "move_pipeline_stage":
      return "Moving the deal…";
    case "set_watch":
      return "Updating the watchlist…";
    default:
      return `${toolLabel(tool)}…`;
  }
}

/** What the activity strip shows for a streaming turn, derived per event. */
export interface ActivityPhase {
  text: string;
  /** true while an external registry fetch runs (LIVE treatment, R-11). */
  live: boolean;
}

export function currentPhase(turn: Pick<Turn, "steps">): ActivityPhase {
  for (let i = turn.steps.length - 1; i >= 0; i--) {
    const s = turn.steps[i];
    if (!s.done) return { text: phaseLine(s), live: isLiveSourceTool(s.tool) };
  }
  return { text: turn.steps.length === 0 ? "Thinking…" : "Writing the answer…", live: false };
}

/** Elapsed-time label for the activity strip ("7s", "1m 05s"). */
export function formatElapsed(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

// ------------------------------------------------------------ step grouping

/**
 * ACT tools whose steps duplicate their (prominent) proposal card — they are
 * left out of the default step lines and only appear under "Show work".
 * Unknown future ACT tools simply render as lines, which is safe.
 */
const PROPOSAL_STEP_TOOLS = new Set([
  "add_to_pipeline",
  "move_pipeline_stage",
  "set_watch",
  "generate_dossier",
  "draft_owner_letter",
  "run_scan",
  "ingest_company",
  "ingest_companies",
]);

export function isProposalStep(step: Pick<StepState, "tool">): boolean {
  return PROPOSAL_STEP_TOOLS.has(step.tool);
}

export interface StepGroup {
  steps: StepState[];
  done: boolean;
  error: boolean;
  /** true when the group contains an external registry fetch (R-11). */
  live: boolean;
}

/**
 * R-13 default rendering: consecutive DONE, error-free steps merge into one
 * group ("Checked your database and searched 3 live registries — 14
 * candidates"); a running or errored step always stands alone so its status
 * glyph is unambiguous. Proposal-duplicate steps are excluded (see above).
 */
export function groupSteps(steps: StepState[]): StepGroup[] {
  const groups: StepGroup[] = [];
  for (const step of steps) {
    if (isProposalStep(step)) continue;
    const mergeable = step.done && !step.error;
    const last = groups[groups.length - 1];
    if (mergeable && last && last.done && !last.error) {
      last.steps.push(step);
      last.live = last.live || isLiveSourceTool(step.tool);
    } else {
      groups.push({
        steps: [step],
        done: step.done,
        error: Boolean(step.error),
        live: isLiveSourceTool(step.tool),
      });
    }
  }
  return groups;
}

/** The one plain-language line for a step group. */
export function groupLabel(group: StepGroup): string {
  if (group.steps.length === 1) {
    const s = group.steps[0];
    return s.error ? `${phaseLine(s)} — failed` : phaseLine(s);
  }
  const liveSteps = group.steps.filter((s) => isLiveSourceTool(s.tool));
  const localSteps = group.steps.filter((s) => !isLiveSourceTool(s.tool));

  const registries = new Set<string>();
  let candidates = 0;
  for (const s of liveSteps) {
    const d = liveDisplayOfStep(s);
    if (d) {
      for (const src of d.sources) if (src.ok) registries.add(src.source);
      candidates += d.candidates.length;
    } else {
      registries.add(`live-step-${s.step}`);
    }
  }
  let matches = 0;
  let sawMatches = false;
  for (const s of localSteps) {
    const n = matchCount(s.summary);
    if (n !== null) {
      matches += n;
      sawMatches = true;
    }
  }

  const heads: string[] = [];
  if (localSteps.length > 0) heads.push("Checked your database");
  if (liveSteps.length > 0) {
    const n = Math.max(registries.size, 1);
    heads.push(
      `${heads.length > 0 ? "searched" : "Searched"} ${count(n, "live registry", "live registries")}`,
    );
  }
  const counts: string[] = [];
  if (sawMatches) counts.push(count(matches, "match", "matches"));
  if (liveSteps.length > 0) counts.push(count(candidates, "candidate"));
  return heads.join(" and ") + (counts.length > 0 ? ` — ${counts.join(", ")}` : "");
}

// ------------------------------------------------------- designed results

/**
 * Tools whose results come from LIVE external registry fetches (R-11).
 * Their results carry the unmistakable "LIVE" treatment in chat — clearly
 * distinct from local-database results ("In your database").
 */
const LIVE_SOURCE_TOOLS = new Set(["registry_search", "discover_companies"]);

export function isLiveSourceTool(tool: string): boolean {
  return LIVE_SOURCE_TOOLS.has(tool);
}

/** The live-candidates display of a step, if it carries one (R-11). */
export function liveDisplayOfStep(step: StepState): Extract<ToolDisplay, { kind: "registry_candidates" }> | null {
  return step.display?.kind === "registry_candidates" ? step.display : null;
}

/**
 * Company ids worth rendering as rich result cards for a set of evidence
 * refs: stored companies only (a "registry" ref is a live hit without a
 * local row), deduped in first-seen order, capped so a broad screen never
 * floods the conversation.
 */
export function companyIdsFromEvidence(evidence: EvidenceRef[], max = 6): number[] {
  const ids: number[] = [];
  for (const ref of evidence) {
    if (ref.companyId === undefined) continue;
    if (ref.kind !== "company" && ref.kind !== "score") continue;
    if (ids.includes(ref.companyId)) continue;
    ids.push(ref.companyId);
    if (ids.length >= max) break;
  }
  return ids;
}

/** Tools whose executed proposals yield a stored document worth inlining. */
const DOCUMENT_TOOLS = new Set(["generate_dossier", "draft_owner_letter"]);

/**
 * The stored document behind an executed dossier/letter proposal, if any —
 * drives the inline typeset rendering in the conversation.
 */
export function proposalDocumentId(p: ProposedAction): number | null {
  if (!DOCUMENT_TOOLS.has(p.tool) || p.status !== "executed") return null;
  const data = p.result?.data;
  if (typeof data !== "object" || data === null) return null;
  const id = (data as { documentId?: unknown }).documentId;
  return typeof id === "number" && Number.isInteger(id) && id > 0 ? id : null;
}

// ---------------------------------------------------------- home suggestions

export interface HomeStats {
  companyCount: number;
  unreadAlerts: number;
  rankedCount: number;
  enrichQueueCount: number;
  pipelineCount: number;
  /** Name of the first active buy-box, if any. */
  activeThesisName?: string;
}

export interface HomeSuggestion {
  id: string;
  /** Chip label (short). */
  label: string;
  /** Full prompt handed to the agent. */
  prompt: string;
  mode?: "chat" | "screen";
  /** false = pre-fill the composer for completion instead of sending. */
  send?: boolean;
}

/**
 * Suggestion chips for the chat-first home, seeded from real platform state —
 * never generic filler: every chip names work that actually exists right now.
 */
/**
 * The universe counts as "small" for discovery-nudging purposes when live
 * discovery is likely to surface companies the screener cannot (R-11).
 */
export const SMALL_UNIVERSE_THRESHOLD = 10_000;

export function homeSuggestions(stats: HomeStats): HomeSuggestion[] {
  const out: HomeSuggestion[] = [];
  if (stats.companyCount === 0) {
    out.push({
      id: "research-first",
      label: "Research a company in Norway",
      prompt: "Research a Norwegian company for me: search the live registries for plumbing or heating companies and suggest one to ingest.",
    });
  }
  // R-11: with a small universe, finding NEW companies must be as easy as
  // browsing existing ones — the discovery chip leads.
  if (stats.companyCount > 0 && stats.companyCount < SMALL_UNIVERSE_THRESHOLD) {
    out.push({
      id: "discover-live",
      label: "Find new companies (live registry search)",
      prompt: "Find new companies in the live registries: ",
      send: false,
    });
  }
  if (stats.unreadAlerts > 0) {
    out.push({
      id: "triage",
      label: `Triage today's ${stats.unreadAlerts} alert${stats.unreadAlerts === 1 ? "" : "s"}`,
      prompt:
        "Triage my unread watchtower alerts: group them by urgency, name the companies affected, and suggest what to do about each group.",
    });
  }
  if (stats.rankedCount > 0) {
    out.push({
      id: "best-fit",
      label: "Show my best-fit targets",
      prompt: `Show my best-fit targets: the top ranked companies${stats.activeThesisName ? ` under the "${stats.activeThesisName}" buy-box` : ""} with their DealScores and what drives them.`,
    });
  }
  if (stats.enrichQueueCount > 0) {
    out.push({
      id: "enrich-queue",
      label: "What's blocking companies from ranking?",
      prompt: `${stats.enrichQueueCount} companies sit in the enrichment queue below the confidence floor. Which are closest to ranking and what data are they missing?`,
    });
  }
  if (stats.pipelineCount > 0) {
    out.push({
      id: "pipeline",
      label: "What's in my pipeline?",
      prompt: "What's in my pipeline? Summarize the deals by stage and flag anything that has gone stale.",
    });
  }
  if (stats.companyCount > 0) {
    out.push({
      id: "research-new",
      label: "Research a new company",
      prompt: "Research the company ",
      send: false,
    });
  }
  // R-13: at most three chips — the greeting stays radically simple.
  return out.slice(0, 3);
}
