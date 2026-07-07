/**
 * Public API of the AI agent runtime (R-08). R-09's assistant surface
 * consumes exactly this module — deep imports into siblings are internals.
 *
 * Entry points:
 * - runAgent(db, req)             — async generator of AgentEvents; return
 *                                   value (generator result) is AgentRunFinal
 * - runAgentToCompletion(db, req) — non-streaming convenience wrapper
 * - executeConfirmedAction(db, {runId, proposalId, reason?})
 *                                 — the ONLY path that executes an ACT
 *                                   proposal, after human confirmation
 * - rejectProposedAction(db, {runId, proposalId})
 * - listAgentRuns(db, limit?) / getAgentRun(db, runId) — history for the UI
 * - AGENT_TOOLS / agentToolSpecs() — tool registry (read-only inspection)
 */

export { runAgent, runAgentToCompletion } from "./runtime";
export {
  executeConfirmedAction,
  rejectProposedAction,
  listAgentRuns,
  getAgentRun,
  type ConfirmActionResult,
} from "./runs";
export { AGENT_TOOLS, agentToolSpecs, getAgentTool } from "./tools";
export type {
  AgentEvent,
  AgentRunFinal,
  AgentRunRecord,
  AgentRunRequest,
  AgentTranscriptEntry,
  AgentTool,
  AgentToolContext,
  AgentToolResult,
  EvidenceRef,
  ProposedAction,
  ProposalStatus,
  RegistryCandidateDisplay,
  RegistrySourceDisplay,
  ToolDisplay,
} from "./types";
