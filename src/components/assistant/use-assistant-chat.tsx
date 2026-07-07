"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { AgentEvent, AgentRunRecord, ProposedAction } from "@/ai/agent";
import {
  broadcastAssistantActivity,
  composeAssistantQuestion,
  isScreenTool,
  parseNdjsonChunk,
  screenerHrefFromScreenArgs,
  type AssistantHistoryEntry,
  type AssistantPageContext,
} from "@/lib/assistant";
import {
  applyEvent,
  executingPhrase,
  newTurn,
  toolLabel,
  turnFromRunRecord,
  type AssistantBoot,
  type Turn,
} from "@/lib/assistant-turns";
import { parseScreenerParams, serializeScreenerParams } from "@/lib/screener-params";
import { useConfirm } from "../confirm-dialog";

/**
 * Shared assistant-conversation state (R-10 chat-first refactor): bootstrap,
 * ndjson streaming into the turn model, proposal resolution (R-02 via the
 * canonical ConfirmDialog) and run-history replay. Both containers — the
 * full-page surface on `/` and the Cmd/Ctrl+J side panel — run their own
 * instance; transport and semantics stay identical.
 */

/** Route context read at send time (no hooks — the panel outlives routes). */
function currentPageContext(): AssistantPageContext {
  const route = window.location.pathname;
  const ctx: AssistantPageContext = { route };
  const company = /^\/companies\/(\d+)/.exec(route);
  if (company) ctx.companyId = Number(company[1]);
  if (route.startsWith("/screener") || route.startsWith("/discovery")) {
    const state = serializeScreenerParams(
      parseScreenerParams(new URLSearchParams(window.location.search)),
    ).toString();
    if (state) ctx.screenerState = state;
  }
  if (route === "/") ctx.note = "assistant home (main conversation surface)";
  else if (route.startsWith("/overview")) ctx.note = "overview (KPIs, funnel, scan status)";
  else if (route.startsWith("/pipeline")) ctx.note = "deal pipeline board";
  else if (route.startsWith("/alerts")) ctx.note = "watchtower alert inbox";
  else if (route.startsWith("/theses")) ctx.note = "buy-box (thesis) builder";
  else if (route.startsWith("/settings")) ctx.note = "settings";
  return ctx;
}

export interface AssistantChat {
  boot: AssistantBoot | null;
  refreshBoot: () => void;
  turns: Turn[];
  streaming: boolean;
  /** The turn currently streaming, if any — feeds the activity strip (R-13). */
  activeTurn: Turn | null;
  /** Phase text while a confirmed action executes ("Writing the dossier…"). */
  executing: string | null;
  replay: Turn | null;
  setReplay: (t: Turn | null) => void;
  send: (message: string, mode?: "chat" | "screen") => Promise<void>;
  abort: () => void;
  /** Start a fresh thread (drops rendered turns; run history keeps them). */
  clearTurns: () => void;
  resolveProposal: (
    runId: number,
    proposal: ProposedAction,
    decision: "confirm" | "reject",
  ) => Promise<void>;
  loadRun: (id: number, onLoaded?: () => void) => void;
  historyError: string | null;
  /** Render once inside the container (canonical R-02 dialog). */
  confirmDialog: ReactNode;
}

export function useAssistantChat(): AssistantChat {
  const router = useRouter();
  const { confirm, confirmDialog } = useConfirm();

  const [boot, setBoot] = useState<AssistantBoot | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [executing, setExecuting] = useState<string | null>(null);
  const [replay, setReplay] = useState<Turn | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const turnSeq = useRef(0);

  // R-13 global research indicator: tell the rest of the app (sidebar pulse)
  // whenever a run streams or a confirmed action executes. Cleared on
  // finish/abort — and on unmount, so no stale pulse survives navigation.
  useEffect(() => {
    const active = streaming || executing !== null;
    broadcastAssistantActivity({ active });
    return () => {
      if (active) broadcastAssistantActivity({ active: false });
    };
  }, [streaming, executing]);

  const refreshBoot = useCallback(() => {
    fetch("/api/assistant")
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<AssistantBoot>;
      })
      .then(setBoot)
      .catch(() => {
        /* the conversation stays usable without bootstrap data */
      });
  }, []);

  // ---------------------------------------------------------- send / abort

  const updateTurn = useCallback((key: string, fn: (t: Turn) => Turn) => {
    setTurns((prev) => prev.map((t) => (t.key === key ? fn(t) : t)));
  }, []);

  const send = useCallback(
    async (message: string, mode: "chat" | "screen" = "chat") => {
      const text = message.trim();
      if (!text || abortRef.current) return;
      setReplay(null);

      // Multi-turn: prior transcript rides along on live-LLM runs only — the
      // deterministic parser would re-detect old action intents from history.
      const history: AssistantHistoryEntry[] = [];
      if (boot?.ai.live) {
        for (const t of turns) {
          if (t.status !== "done" || !t.final) continue;
          history.push({ role: "user", text: t.question });
          history.push({ role: "assistant", text: t.final.answer });
        }
      }
      const question = composeAssistantQuestion(text, {
        context: currentPageContext(),
        history: history.length > 0 ? history : undefined,
      });

      turnSeq.current += 1;
      const key = `t-${turnSeq.current}`;
      const turn = newTurn(key, text, mode);
      setTurns((prev) => [...prev, turn]);
      setStreaming(true);
      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const res = await fetch("/api/assistant", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ question }),
          signal: controller.signal,
        });
        if (!res.ok || !res.body) {
          const data = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(data.error ?? `HTTP ${res.status}`);
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let latest = turn;
        for (;;) {
          const { done, value } = await reader.read();
          const chunk = decoder.decode(value ?? new Uint8Array(), { stream: !done });
          const parsed = parseNdjsonChunk(buffer, done ? `${chunk}\n` : chunk);
          buffer = parsed.rest;
          for (const raw of parsed.events) {
            latest = applyEvent(latest, raw as AgentEvent);
          }
          updateTurn(key, () => latest);
          if (done) break;
        }
        if (latest.status === "streaming") {
          // Stream ended without a final event (connection cut server-side).
          updateTurn(key, (t) => ({ ...t, status: "interrupted" }));
        }
        // NL screen authoring (R-09): navigate to the URL state the agent's
        // screen tool produced — the URL stays the source of truth (S6).
        if (mode === "screen" && latest.status === "done") {
          const screenStep = [...latest.steps].reverse().find((s) => isScreenTool(s.tool) && !s.error);
          const href = screenStep ? screenerHrefFromScreenArgs(screenStep.args) : null;
          if (href) router.push(href);
        }
      } catch (err) {
        if (controller.signal.aborted) {
          updateTurn(key, (t) => ({ ...t, status: "interrupted" }));
        } else {
          updateTurn(key, (t) => ({
            ...t,
            status: "error",
            error: err instanceof Error ? err.message : "Request failed",
          }));
        }
      } finally {
        abortRef.current = null;
        setStreaming(false);
      }
    },
    [boot, turns, router, updateTurn],
  );

  const abort = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const clearTurns = useCallback(() => {
    abortRef.current?.abort();
    setTurns([]);
    setReplay(null);
  }, []);

  // ----------------------------------------------------- proposal handling

  const setProposalState = useCallback((runId: number, next: ProposedAction) => {
    setTurns((prev) =>
      prev.map((t) =>
        t.runId === runId
          ? { ...t, proposals: t.proposals.map((p) => (p.id === next.id ? next : p)) }
          : t,
      ),
    );
    setReplay((prev) =>
      prev && prev.runId === runId
        ? { ...prev, proposals: prev.proposals.map((p) => (p.id === next.id ? next : p)) }
        : prev,
    );
  }, []);

  const resolveProposal = useCallback(
    async (runId: number, proposal: ProposedAction, decision: "confirm" | "reject") => {
      let reason = "";
      if (decision === "confirm") {
        // R-02: the canonical confirmation restates target + impact; the
        // reason field is mandatory where the proposal requires one.
        const res = await confirm({
          title: "Confirm agent action",
          body: (
            <>
              <p>{proposal.summary}.</p>
              {proposal.note ? <p className="mt-1 text-xs text-ink-faint">{proposal.note}</p> : null}
            </>
          ),
          actionLabel: toolLabel(proposal.tool),
          reason: proposal.requiresReason
            ? { label: "Reason (stored with the deal)", placeholder: "Required — feeds calibration" }
            : undefined,
        });
        if (!res.confirmed) return;
        reason = res.reason;
      }
      // Activity strip while the confirmed action runs ("Writing the dossier…").
      if (decision === "confirm") setExecuting(executingPhrase(proposal.tool));
      try {
        const res = await fetch("/api/assistant/actions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            runId,
            proposalId: proposal.id,
            decision,
            ...(reason ? { reason } : {}),
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          proposal?: ProposedAction;
          error?: string;
        };
        if (data.proposal) {
          setProposalState(runId, data.proposal);
        } else if (!res.ok) {
          setProposalState(runId, {
            ...proposal,
            status: "failed",
            error: data.error ?? `HTTP ${res.status}`,
          });
        }
        // Executed actions change server-rendered surfaces (pipeline, docs…).
        if (data.ok && decision === "confirm") router.refresh();
      } catch (err) {
        setProposalState(runId, {
          ...proposal,
          status: "failed",
          error: err instanceof Error ? err.message : "Request failed",
        });
      } finally {
        setExecuting(null);
      }
    },
    [confirm, router, setProposalState],
  );

  // -------------------------------------------------------------- history

  const loadRun = useCallback((id: number, onLoaded?: () => void) => {
    setHistoryError(null);
    fetch(`/api/assistant/runs/${id}`)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<{ run: AgentRunRecord }>;
      })
      .then((data) => {
        setReplay(turnFromRunRecord(data.run));
        onLoaded?.();
      })
      .catch((err: unknown) =>
        setHistoryError(err instanceof Error ? err.message : "Could not load the run"),
      );
  }, []);

  // Newest streaming turn — what the activity strip narrates.
  let activeTurn: Turn | null = null;
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i].status === "streaming") {
      activeTurn = turns[i];
      break;
    }
  }

  return {
    boot,
    refreshBoot,
    turns,
    streaming,
    activeTurn,
    executing,
    replay,
    setReplay,
    send,
    abort,
    clearTurns,
    resolveProposal,
    loadRun,
    historyError,
    confirmDialog,
  };
}
