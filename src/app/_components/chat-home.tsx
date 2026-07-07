"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { CircleStop, CornerDownLeft, Globe, Plus, Send } from "lucide-react";
import { OPEN_ASSISTANT_EVENT, type OpenAssistantDetail } from "@/lib/assistant";
import type { HomeSuggestion } from "@/lib/assistant-turns";
import { assistantPrompts, stripAssistantBlocks } from "@/lib/assistant";
import { timeAgo } from "@/lib/format";
import { cn } from "@/components/ui";
import { useModKey } from "@/components/command-palette";
import { useAssistantChat } from "@/components/assistant/use-assistant-chat";
import { ThinkingDots, TurnView } from "@/components/assistant/chat";
import { FirstRunSetup } from "@/components/first-run";

/**
 * DEALDIGGA chat-first home (R-10): the main page IS the AI conversation
 * surface. Empty state = centered greeting over the brand hero, a large
 * composer, suggestion chips seeded from real platform state, and recent
 * conversations. Once a run starts the page becomes the conversation, with
 * agent work rendered as designed results (shared renderers in
 * src/components/assistant/chat.tsx). This surface owns Cmd/Ctrl+J and the
 * OPEN_ASSISTANT_EVENT while on `/` — the side panel covers every other
 * route with the same machinery.
 */

export interface ChatHomeProps {
  suggestions: HomeSuggestion[];
  /** Real-state subtitle under the greeting (honest numbers, never filler). */
  statusNote: string;
  /** First-run integration: the greeting is the new first-run surface. */
  firstRun: { show: boolean; hasThesis: boolean; firstThesisId?: number } | null;
}

export function ChatHome({ suggestions, statusNote, firstRun }: ChatHomeProps) {
  const router = useRouter();
  const mod = useModKey();
  const chat = useAssistantChat();

  const [input, setInput] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);

  const inConversation = chat.turns.length > 0 || chat.replay !== null;

  useEffect(() => {
    chat.refreshBoot();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- boot once on mount
  }, []);

  // Keep the newest content in view while streaming.
  useEffect(() => {
    if (inConversation) endRef.current?.scrollIntoView({ block: "end" });
  }, [chat.turns, chat.replay, inConversation]);

  const send = useCallback(
    (message: string, mode: "chat" | "screen" = "chat") => {
      setInput("");
      void chat.send(message, mode);
    },
    [chat],
  );

  // -------------------------- home owns Cmd+J + openAssistant while on `/`

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "j") {
        e.preventDefault();
        inputRef.current?.focus();
      }
    }
    function onOpenEvent(e: Event) {
      const detail = (e as CustomEvent<OpenAssistantDetail>).detail ?? {};
      chat.setReplay(null);
      if (detail.prompt) {
        if (detail.send) send(detail.prompt, detail.mode ?? "chat");
        else setInput(detail.prompt);
      }
      inputRef.current?.focus();
    }
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener(OPEN_ASSISTANT_EVENT, onOpenEvent);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener(OPEN_ASSISTANT_EVENT, onOpenEvent);
    };
  }, [chat, send]);

  const { boot, replay, turns } = chat;
  const showEgressNote = Boolean(boot && boot.ai.live && !boot.sendConfidential);

  const composer = (
    <div>
      <div
        className={cn(
          "flex items-end gap-2 rounded-xl border border-edge2 bg-panel p-2 shadow-pop transition-colors",
          "focus-within:border-accent/50 focus-within:ring-1 focus-within:ring-accent/30",
        )}
      >
        <textarea
          ref={inputRef}
          rows={inConversation ? 2 : 3}
          value={input}
          autoFocus
          aria-label="Ask DealDigga"
          placeholder='Ask anything or say what to do — "Norwegian plumbing companies, owner 60+", "research Spilka Industri", "triage my alerts"…'
          className="max-h-40 w-full resize-none bg-transparent px-1.5 py-1 text-sm text-ink outline-none placeholder:text-ink-faint"
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              if (!chat.streaming) send(input);
            }
          }}
        />
        {chat.streaming ? (
          <button
            title="Stop the run"
            aria-label="Stop the run"
            className="flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-edge2 text-ink-dim transition-colors hover:text-ink"
            onClick={chat.abort}
          >
            <CircleStop size={16} />
          </button>
        ) : (
          <button
            aria-label="Send"
            disabled={!input.trim()}
            className="flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-lg bg-accent text-app transition-opacity disabled:cursor-default disabled:opacity-30"
            onClick={() => send(input)}
          >
            <Send size={15} />
          </button>
        )}
      </div>
      <div className="mt-1.5 flex items-center gap-2 px-1 text-[10px] text-ink-faint">
        <span className="flex items-center gap-1">
          <CornerDownLeft size={9} aria-hidden /> send
        </span>
        {/* R-11: finding NEW companies is always one click away. */}
        <button
          className="flex cursor-pointer items-center gap-1 rounded-full border border-accent/40 px-2 py-0.5 text-accent transition-colors hover:bg-accent/10"
          title="Search the public registries live for companies not in your database yet"
          onClick={() => {
            setInput(assistantPrompts.discoverCompanies());
            inputRef.current?.focus();
          }}
        >
          <Globe size={9} aria-hidden /> Find new companies
        </button>
        <span className="hidden sm:inline">Mutations always ask for confirmation before running.</span>
        <span className="ml-auto flex items-center gap-1.5" title={boot?.ai.detail}>
          <span
            className={cn(
              "inline-block size-1.5 rounded-full",
              boot?.ai.live ? "bg-positive" : "bg-ink-faint",
            )}
          />
          {boot ? (boot.ai.live ? boot.ai.label : "Deterministic analyst — no LLM key") : "…"}
          <span className="ml-1 font-mono">{mod}J</span>
        </span>
      </div>
    </div>
  );

  // ------------------------------------------------------------ empty home

  if (!inConversation) {
    return (
      <div className="relative flex min-h-[calc(100vh-6rem)] flex-col">
        {/* Brand hero, veiled per theme (--hero-veil) — text never depends on it. */}
        <div className="brand-hero inset-x-0 top-0 -mx-6 -mt-6 h-[46vh] min-h-72 lg:-mx-8" aria-hidden>
          <Image
            src="/brand/dealdigga-hero.png"
            alt=""
            fill
            priority
            sizes="100vw"
            className="object-cover"
          />
        </div>

        <div className="anim-fade-up relative mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center py-10">
          <div className="flex flex-col items-center text-center">
            <Image
              src="/brand/dealdigga-mark.png"
              alt="DealDigga"
              width={56}
              height={56}
              priority
              className="rounded-2xl"
            />
            <h1 className="mt-4 text-2xl font-bold tracking-tight sm:text-3xl">
              What should we dig up today?
            </h1>
            <p className="mt-1.5 text-sm text-ink-dim">{statusNote}</p>
          </div>

          <div className="mt-6">{composer}</div>

          {suggestions.length > 0 ? (
            <div className="anim-stagger mt-3 flex flex-wrap justify-center gap-2">
              {suggestions.map((s) => (
                <button
                  key={s.id}
                  className="card-lift cursor-pointer rounded-full border border-edge2 bg-panel px-3 py-1.5 text-xs text-ink-dim hover:border-accent/40 hover:text-ink"
                  onClick={() => {
                    if (s.send === false) {
                      setInput(s.prompt);
                      inputRef.current?.focus();
                    } else {
                      send(s.prompt, s.mode ?? "chat");
                    }
                  }}
                >
                  {s.label}
                </button>
              ))}
            </div>
          ) : null}

          {firstRun?.show ? (
            <div className="anim-fade-up mt-8">
              <FirstRunSetup hasThesis={firstRun.hasThesis} firstThesisId={firstRun.firstThesisId} />
            </div>
          ) : null}

          {/* Recent conversations (persisted agent runs) */}
          {!firstRun?.show && boot && boot.runs.length > 0 ? (
            <div className="mt-10">
              <div className="mb-2 px-1 text-[11px] font-medium uppercase tracking-wider text-ink-faint">
                Recent conversations
              </div>
              {chat.historyError ? (
                <div className="px-1 py-1 text-xs text-flag-gate">{chat.historyError}</div>
              ) : null}
              <ul className="anim-stagger flex flex-col gap-1">
                {boot.runs.slice(0, 6).map((run) => (
                  <li key={run.id}>
                    <button
                      className="card-lift w-full cursor-pointer rounded-lg border border-edge bg-panel px-3 py-2 text-left hover:border-edge2"
                      onClick={() => chat.loadRun(run.id)}
                    >
                      <div className="truncate text-sm text-ink">
                        {stripAssistantBlocks(run.question) || "(empty question)"}
                      </div>
                      <div className="tnum mt-0.5 flex items-center gap-2 text-[10px] text-ink-faint">
                        <span>{timeAgo(run.startedAt)}</span>
                        <span>{run.live ? (run.model ?? run.provider) : "deterministic"}</span>
                        <span className={cn(run.status === "error" && "text-flag-gate")}>
                          {run.status === "running" ? "interrupted" : run.status}
                        </span>
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
        {chat.confirmDialog}
      </div>
    );
  }

  // ---------------------------------------------------------- conversation

  return (
    <div className="mx-auto flex min-h-[calc(100vh-6rem)] w-full max-w-3xl flex-col">
      <div className="anim-fade-in mb-4 flex items-center gap-2">
        <Image src="/brand/dealdigga-mark.png" alt="" width={22} height={22} className="rounded-md" aria-hidden />
        <span className="text-sm font-semibold tracking-tight">
          {replay ? `Conversation #${replay.runId}` : "New conversation"}
        </span>
        {chat.streaming ? (
          <span className="text-[11px] text-ink-faint">
            <ThinkingDots label="Digging" />
          </span>
        ) : null}
        <button
          className="ml-auto flex cursor-pointer items-center gap-1 rounded-md border border-edge2 px-2 py-1 text-xs text-ink-dim transition-colors hover:bg-panel2 hover:text-ink"
          onClick={() => {
            chat.clearTurns();
            setInput("");
            chat.refreshBoot();
            inputRef.current?.focus();
          }}
        >
          <Plus size={12} aria-hidden /> New conversation
        </button>
      </div>

      {showEgressNote ? (
        <div className="mb-3 rounded-md border border-edge bg-panel2/50 px-3 py-1.5 text-[11px] text-ink-faint">
          Confidential fields (buy-box parameters, deal notes, valuations) are withheld from AI
          prompts — change in Settings → AI.
        </div>
      ) : null}

      {replay ? (
        <div className="mb-3 flex items-center justify-between gap-2 rounded-md border border-edge2 bg-panel2/60 px-2.5 py-1.5 text-[11px] text-ink-dim">
          <span>Replaying run #{replay.runId} from history — new messages start a fresh thread.</span>
          <button
            className="shrink-0 cursor-pointer text-accent hover:underline"
            onClick={() => chat.setReplay(null)}
          >
            Close replay
          </button>
        </div>
      ) : null}

      <div className="flex-1">
        {(replay ? [replay] : turns).map((turn) => (
          <TurnView
            key={turn.key}
            turn={turn}
            tools={boot?.tools}
            wide
            onResolve={chat.resolveProposal}
            onApplyScreen={(href) => router.push(href)}
            onFollowUp={(prompt) => send(prompt)}
          />
        ))}
        <div ref={endRef} />
      </div>

      <div className="sticky bottom-0 -mx-2 bg-app px-2 pb-4 pt-2">{composer}</div>
      {chat.confirmDialog}
    </div>
  );
}
