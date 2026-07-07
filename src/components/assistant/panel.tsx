"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Bot, CircleStop, Clock, CornerDownLeft, Globe, Send, Sparkles, X } from "lucide-react";
import { OPEN_ASSISTANT_EVENT, assistantPrompts, type OpenAssistantDetail } from "@/lib/assistant";
import { Button, cn } from "../ui";
import { useModKey } from "../command-palette";
import { useAssistantChat } from "./use-assistant-chat";
import { ActivityStrip, HistoryList, TurnView } from "./chat";

/**
 * The assistant SIDE PANEL (R-09, slimmed in R-10): a persistent, non-modal
 * companion on every route EXCEPT `/` — the home route IS the conversation
 * (src/app/_components/chat-home.tsx) and owns Cmd/Ctrl+J and the
 * OPEN_ASSISTANT_EVENT there. Both containers share the turn model
 * (src/lib/assistant-turns.ts), the state hook (use-assistant-chat.tsx) and
 * the designed-result renderers (chat.tsx). Fully functional on the
 * deterministic fallback (no LLM key).
 */

export function AssistantPanel() {
  const router = useRouter();
  const pathname = usePathname();
  const mod = useModKey();
  const chat = useAssistantChat();

  const [open, setOpen] = useState(false);
  const [view, setView] = useState<"chat" | "history">("chat");
  const [input, setInput] = useState("");

  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);

  // `/` is the full-page conversation — the side panel stands down there.
  const homeOwnsAssistant = pathname === "/";

  const openPanel = useCallback(() => {
    restoreRef.current = document.activeElement as HTMLElement | null;
    setOpen(true);
    chat.refreshBoot();
  }, [chat]);

  const closePanel = useCallback(() => {
    setOpen(false);
    restoreRef.current?.focus?.();
  }, []);

  // Focus the input when the panel opens (or the view returns to chat).
  useEffect(() => {
    if (open && view === "chat") inputRef.current?.focus();
  }, [open, view]);

  // Keep the newest content in view while streaming.
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chat.turns, chat.replay, view]);

  const send = useCallback(
    (message: string, mode: "chat" | "screen" = "chat") => {
      setView("chat");
      setInput("");
      void chat.send(message, mode);
    },
    [chat],
  );

  // ------------------------------------------------------ global listeners

  useEffect(() => {
    if (homeOwnsAssistant) return; // chat-home installs its own listeners
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "j") {
        e.preventDefault();
        if (open) closePanel();
        else openPanel();
      }
    }
    function onOpenEvent(e: Event) {
      const detail = (e as CustomEvent<OpenAssistantDetail>).detail ?? {};
      if (!open) openPanel();
      setView("chat");
      chat.setReplay(null);
      if (detail.prompt) {
        if (detail.send) send(detail.prompt, detail.mode ?? "chat");
        else setInput(detail.prompt);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener(OPEN_ASSISTANT_EVENT, onOpenEvent);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener(OPEN_ASSISTANT_EVENT, onOpenEvent);
    };
  }, [homeOwnsAssistant, open, openPanel, closePanel, send, chat]);

  // ------------------------------------------------------------ rendering

  const { boot, replay, turns } = chat;
  const showEgressNote = Boolean(boot && boot.ai.live && !boot.sendConfidential);

  if (!open || homeOwnsAssistant) return null;

  return (
    <>
      <aside
        role="complementary"
        aria-label="AI assistant"
        className="anim-slide-in-right fixed inset-y-0 right-0 z-40 flex w-full max-w-md flex-col border-l border-edge bg-panel shadow-modal"
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            closePanel();
          }
        }}
      >
        {/* Header */}
        <div className="flex items-center gap-2 border-b border-edge px-3 py-2.5">
          <Sparkles size={15} aria-hidden className="shrink-0 text-accent" />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold tracking-tight">Assistant</div>
            <div className="truncate text-[11px] text-ink-faint" title={boot?.ai.detail}>
              {boot ? (
                <>
                  <span
                    className={cn(
                      "mr-1 inline-block size-1.5 rounded-full align-middle",
                      boot.ai.live ? "bg-positive" : "bg-ink-faint",
                    )}
                  />
                  {boot.ai.live ? boot.ai.label : "Deterministic analyst — no LLM key"}
                </>
              ) : (
                "…"
              )}
            </div>
          </div>
          <Button
            variant="ghost"
            className="px-2 py-1 text-xs"
            aria-pressed={view === "history"}
            title="Run history"
            onClick={() => {
              setView(view === "history" ? "chat" : "history");
              if (view !== "history") chat.refreshBoot();
            }}
          >
            <Clock size={13} /> History
          </Button>
          <button
            aria-label="Close assistant"
            title={`Close (${mod}J)`}
            className="cursor-pointer rounded-md p-1 text-ink-faint outline-offset-2 hover:text-ink focus-visible:outline focus-visible:outline-accent"
            onClick={closePanel}
          >
            <X size={15} />
          </button>
        </div>

        {showEgressNote ? (
          <div className="border-b border-edge bg-panel2/50 px-3 py-1.5 text-[11px] text-ink-faint">
            Confidential fields (buy-box parameters, deal notes, valuations) are withheld from
            AI prompts — change in Settings → AI.
          </div>
        ) : null}

        {/* Body */}
        {view === "history" ? (
          <HistoryList
            runs={boot?.runs ?? []}
            error={chat.historyError}
            onSelect={(id) => chat.loadRun(id, () => setView("chat"))}
          />
        ) : (
          <div ref={scrollRef} className="flex-1 overflow-y-auto overscroll-contain px-3 py-3">
            {replay ? (
              <div className="mb-3 flex items-center justify-between gap-2 rounded-md border border-edge2 bg-panel2/60 px-2.5 py-1.5 text-[11px] text-ink-dim">
                <span>
                  Replaying run #{replay.runId} from history — new messages start a fresh thread.
                </span>
                <button
                  className="shrink-0 cursor-pointer text-accent hover:underline"
                  onClick={() => chat.setReplay(null)}
                >
                  Back to chat
                </button>
              </div>
            ) : null}
            {(replay ? [replay] : turns).length === 0 ? (
              <AssistantIntro live={boot?.ai.live} onAsk={(p) => send(p)} />
            ) : (
              (replay ? [replay] : turns).map((turn) => (
                <TurnView
                  key={turn.key}
                  turn={turn}
                  tools={boot?.tools}
                  onResolve={chat.resolveProposal}
                  onApplyScreen={(href) => router.push(href)}
                  onFollowUp={(prompt) => send(prompt)}
                />
              ))
            )}
          </div>
        )}

        {/* Composer */}
        {view === "chat" ? (
          <div className="border-t border-edge p-2.5">
            {/* THE run-activity state (R-13), pinned above the composer. */}
            <ActivityStrip turn={chat.activeTurn} executing={chat.executing} />
            <div className="flex items-end gap-1.5">
              <textarea
                ref={inputRef}
                rows={2}
                value={input}
                aria-label="Ask the assistant"
                placeholder='Ask about your data or say what to do — "Norwegian targets, owner 60+", "add Spilka to the pipeline"…'
                className="max-h-32 w-full resize-none rounded-md border border-edge2 bg-panel2/60 px-2.5 py-1.5 text-sm text-ink placeholder:text-ink-faint focus:border-accent/50 focus:outline-none focus:ring-1 focus:ring-accent/30"
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    if (!chat.streaming) send(input);
                  }
                }}
              />
              {chat.streaming ? (
                <Button variant="outline" title="Stop the run" onClick={chat.abort}>
                  <CircleStop size={14} /> Stop
                </Button>
              ) : (
                <Button
                  variant="primary"
                  aria-label="Send"
                  disabled={!input.trim()}
                  onClick={() => send(input)}
                >
                  <Send size={14} />
                </Button>
              )}
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] text-ink-faint">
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
              <span>Mutations always ask for confirmation.</span>
              <span className="ml-auto font-mono">{mod}J</span>
            </div>
          </div>
        ) : null}
      </aside>
      {chat.confirmDialog}
    </>
  );
}

// -------------------------------------------------------------- empty state

function AssistantIntro({ live, onAsk }: { live?: boolean; onAsk: (prompt: string) => void }) {
  const examples = [
    "Which ranked companies have succession signals?",
    "Norwegian plumbing companies, owner 60+",
    "Triage my unread watchtower alerts",
  ];
  return (
    <div className="anim-fade-up flex flex-col items-center gap-2 px-4 py-10 text-center">
      <Bot size={20} aria-hidden className="text-ink-faint" />
      <div className="text-sm font-semibold">Ask about your deal data</div>
      <p className="max-w-xs text-xs leading-relaxed text-ink-dim">
        The assistant screens the ingested universe, explains scores with their evidence, and
        proposes actions (pipeline, watchlist, dossiers) that only run after you confirm.
        {live === false
          ? " Running on the deterministic analyst (no LLM key): answers come from structured data without AI analysis."
          : ""}
      </p>
      <div className="mt-2 flex flex-col gap-1.5">
        {examples.map((ex) => (
          <button
            key={ex}
            className="cursor-pointer rounded-md border border-edge2 px-2.5 py-1.5 text-xs text-ink-dim transition-colors hover:bg-panel2 hover:text-ink"
            onClick={() => onAsk(ex)}
          >
            {ex}
          </button>
        ))}
      </div>
    </div>
  );
}
