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
    case "final":
      return {
        ...turn,
        runId: ev.runId,
        final: { answer: ev.answer, evidence: ev.evidence },
        proposals: ev.proposals,
        status: "done",
      };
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
  return out.slice(0, 4);
}
