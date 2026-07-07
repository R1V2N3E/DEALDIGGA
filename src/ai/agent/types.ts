import type { z } from "zod";
import type { DB } from "@/db";
import type { AiProviderId } from "../types";

/**
 * Agent-runtime contract (R-08). R-09's UI consumes these types via
 * `@/ai/agent`. Everything here is additive surface — extend, never break.
 */

// ------------------------------------------------------------ evidence refs

/**
 * One record that informed an answer (grounding, ai-quality charter §2.5):
 * which tool surfaced it, which stored row it is, and — where the row carries
 * provenance — the original source + fetch date.
 */
export interface EvidenceRef {
  tool: string;
  /**
   * What kind of record this points at. "registry" refs (R-08b) point at a
   * LIVE registry search hit that is not stored locally yet.
   */
  kind: "company" | "score" | "alert" | "thesis" | "deal" | "document" | "scan" | "registry";
  /** Human-readable label, e.g. the company name. */
  label: string;
  companyId?: number;
  registryKey?: string;
  /** Data source id (provenance), e.g. "brreg". */
  source?: string;
  /** Human-followable reference (registry URL / record locator). */
  ref?: string;
  fetchedAt?: string;
}

// ----------------------------------------------------------- tool displays

/**
 * One live registry candidate as the UI renders it (R-11 source marking):
 * enough to show the card, link the source, and offer ingest. `companyId`
 * is set when the candidate already exists in the local database.
 */
export interface RegistryCandidateDisplay {
  source: string;
  registryKey: string;
  name: string;
  country: string;
  city?: string;
  industry?: string;
  legalForm?: string;
  status?: string;
  /** Human size hint where the source publishes one, e.g. "24 employees". */
  sizeHint?: string;
  registryUrl?: string;
  sourceRef?: string;
  fetchedAt?: string;
  /** Present when this candidate is already ingested locally. */
  companyId?: number;
}

/** Per-source outcome line for the live-results header (searched/skipped). */
export interface RegistrySourceDisplay {
  source: string;
  ok: boolean;
  /** Candidates returned (ok sources). */
  count?: number;
  /** The registry's own total match count, when reported. */
  total?: number;
  /** Skip/failure reason id (non-ok sources), e.g. "budget_exhausted". */
  reason?: string;
  /** Human detail for the skip/failure. */
  detail?: string;
  warnings?: string[];
}

/**
 * Structured render payload a tool can attach to its result (additive,
 * R-11). The UI uses it to render designed results — most importantly the
 * UNMISTAKABLE "live registry" treatment on externally fetched candidates.
 * Unknown kinds must be ignored by renderers.
 */
export type ToolDisplay = {
  kind: "registry_candidates";
  /** Card-group heading, e.g. "Live registry search". */
  title: string;
  /** Human description of what was searched. */
  query: string;
  candidates: RegistryCandidateDisplay[];
  sources: RegistrySourceDisplay[];
};

// -------------------------------------------------------------------- tools

export interface AgentToolContext {
  db: DB;
  /**
   * Security charter §6.3: false when tool output will be embedded in
   * prompts to an external LLM and the confidential-egress opt-in is off.
   * Deterministic (local) runs always pass true — nothing leaves the machine.
   */
  egressAllowed: boolean;
  now: Date;
}

/** What a READ tool returns into the loop (and the transcript). */
export interface AgentToolResult {
  /** JSON-serializable payload the model (or fallback composer) reads. */
  data: unknown;
  /** Records that back the payload — cited on the final answer. */
  evidence: EvidenceRef[];
  /** One-line human summary for step rendering. */
  summary: string;
  /** Fields withheld from the payload by the §6.3 egress gate, if any. */
  redacted?: string[];
  /** Structured render payload for designed results (R-11), if any. */
  display?: ToolDisplay;
}

export interface AgentReadTool<A = unknown> {
  kind: "read";
  name: string;
  description: string;
  /** Runtime validator; the arg type A is enforced at the definition site. */
  schema: z.ZodType;
  run(ctx: AgentToolContext, args: A): AgentToolResult | Promise<AgentToolResult>;
}

/** Result of executing a confirmed ACT tool. */
export interface AgentActionResult {
  summary: string;
  data?: unknown;
}

export interface AgentActTool<A = unknown> {
  kind: "act";
  name: string;
  description: string;
  /** Runtime validator; the arg type A is enforced at the definition site. */
  schema: z.ZodType;
  /**
   * Validate the action against current state and produce the human-readable
   * proposal. Returns an error string when the action cannot be proposed
   * (e.g. unknown company) — the loop feeds that back to the model.
   */
  propose(
    ctx: AgentToolContext,
    args: A,
  ): { summary: string; requiresReason?: boolean; note?: string } | { error: string };
  /**
   * Execute the action. NEVER called by the agent loop — only by
   * executeConfirmedAction after explicit human confirmation (R-02 matrix).
   */
  execute(ctx: AgentToolContext, args: A, opts: { reason?: string }): Promise<AgentActionResult> | AgentActionResult;
}

/**
 * Type-erased union for the registry. `never` args make any concrete tool
 * assignable (method bivariance); the dispatcher validates with the tool's
 * own zod schema before calling.
 */
export type AgentTool = AgentReadTool<never> | AgentActTool<never>;

// ---------------------------------------------------------------- proposals

export type ProposalStatus = "proposed" | "executed" | "rejected" | "failed";

/**
 * A mutating action the agent wants taken. The loop never executes these;
 * the caller (R-09 UI) renders a confirmation card and calls
 * executeConfirmedAction / rejectProposedAction.
 */
export interface ProposedAction {
  /** Unique within the run, e.g. "p1". */
  id: string;
  tool: string;
  args: Record<string, unknown>;
  /** Human description, e.g. "Add Spilka Industri AS to the pipeline". */
  summary: string;
  /** R-02 confirm-reason semantics: the confirm UI must collect a reason. */
  requiresReason?: boolean;
  /** Extra context for the confirmation card. */
  note?: string;
  status: ProposalStatus;
  createdAt: string;
  resolvedAt?: string;
  result?: AgentActionResult;
  error?: string;
}

// --------------------------------------------------------------- transcript

/** Persisted, displayable run history (agent_runs.transcript_json). */
export type AgentTranscriptEntry =
  | { type: "user"; text: string; at: string }
  | { type: "assistant"; text: string; at: string }
  | {
      type: "tool";
      tool: string;
      args: Record<string, unknown>;
      summary: string;
      evidence: EvidenceRef[];
      redacted?: string[];
      error?: string;
      /** Structured render payload (R-11) so replays mark sources too. */
      display?: ToolDisplay;
      at: string;
    }
  | { type: "proposal"; proposalId: string; tool: string; summary: string; at: string };

// ------------------------------------------------------------------- events

/** Streaming-friendly step events (R-09 renders these live). */
export type AgentEvent =
  | { type: "run_started"; runId: number; provider: AiProviderId; model: string | null; live: boolean }
  | { type: "text"; text: string }
  | { type: "tool_call_started"; step: number; tool: string; args: Record<string, unknown> }
  | {
      type: "tool_call_finished";
      step: number;
      tool: string;
      summary: string;
      evidence: EvidenceRef[];
      redacted?: string[];
      error?: string;
      /** Structured render payload for designed results (R-11), if any. */
      display?: ToolDisplay;
    }
  | { type: "proposal"; proposal: ProposedAction }
  | { type: "final"; runId: number; answer: string; evidence: EvidenceRef[]; proposals: ProposedAction[] }
  | { type: "error"; runId: number; message: string };

// --------------------------------------------------------------- run shapes

export interface AgentRunRequest {
  question: string;
  /** Max model turns before the loop force-finishes. Default 6. */
  maxSteps?: number;
  /** Injectable clock for deterministic tests. */
  now?: Date;
}

/** Terminal state of a run — also the generator's return value. */
export interface AgentRunFinal {
  runId: number;
  status: "done" | "error";
  answer: string;
  evidence: EvidenceRef[];
  proposals: ProposedAction[];
  provider: AiProviderId;
  model: string | null;
  live: boolean;
  error?: string;
}

/** agent_runs row shape for history rendering. */
export interface AgentRunRecord {
  id: number;
  startedAt: string;
  finishedAt: string | null;
  status: "running" | "done" | "error";
  question: string;
  provider: string;
  model: string | null;
  live: boolean;
  transcript: AgentTranscriptEntry[];
  proposals: ProposedAction[];
  error: string | null;
}
