"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { KanbanSquare, StickyNote, Trash2 } from "lucide-react";
import { Button, EmptyState, Spinner, cn } from "@/components/ui";
import { AskAiButton } from "@/components/assistant/ask-ai";
import { assistantPrompts } from "@/lib/assistant";
import { useConfirm } from "@/components/confirm-dialog";
import { countryFlag } from "@/lib/format";
import {
  STAGE_LABELS,
  STAGE_ORDER,
  stageChangeGuard,
  stageReasonNote,
  type StageId,
} from "@/lib/pipeline-stages";

interface PipelineItem {
  id: number;
  companyId: number;
  stage: string;
  notes: string | null;
  companyName: string;
  country: string;
  city: string | null;
  industryLabel: string | null;
  employeesCount: number | null;
  updatedAt: string;
}

// Stage colors per ux charter §5 (StagePill): neutral palette, closed =
// tier-A emerald, passed = zinc — never warm (a passed deal is not an error).
const STAGE_TONES: Record<StageId, string> = {
  identified: "border-t-edge2",
  researched: "border-t-edge2",
  contacted: "border-t-edge2",
  in_dialogue: "border-t-edge2",
  loi: "border-t-edge2",
  diligence: "border-t-edge2",
  closed: "border-t-tier-a",
  passed: "border-t-tier-d",
};

export default function PipelinePage() {
  const [items, setItems] = useState<PipelineItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [dragId, setDragId] = useState<number | null>(null);
  const [overStage, setOverStage] = useState<string | null>(null);
  const [notesFor, setNotesFor] = useState<number | null>(null);
  const [notesDraft, setNotesDraft] = useState("");
  /** Card with an in-flight mutation — pending until the server acks (§1.3). */
  const [busyId, setBusyId] = useState<number | null>(null);
  const { confirm, confirmDialog } = useConfirm();

  const [note, setNote] = useState<string | null>(null);
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flash = useCallback((text: string) => {
    setNote(text);
    if (noteTimer.current) clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => setNote(null), 5000);
  }, []);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/pipeline");
      const data = (await res.json()) as { items: PipelineItem[] };
      setItems(data.items);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  /**
   * Stage moves are not on the §1.3 optimistic allowlist: guarded per the
   * §1.2 matrix, then pending (card dimmed) until the server acknowledges.
   * Failures leave the board unchanged and say so.
   */
  async function moveTo(item: PipelineItem, target: StageId) {
    if (item.stage === target || busyId !== null) return;
    const guard = stageChangeGuard(item.stage, target);
    const fromLabel = STAGE_LABELS[item.stage as StageId] ?? item.stage;
    const toLabel = STAGE_LABELS[target];
    let reason = "";
    if (guard.kind !== "none") {
      const backwards = STAGE_ORDER.indexOf(target) < STAGE_ORDER.indexOf(item.stage as StageId);
      const res = await confirm(
        target === "passed"
          ? {
              title: `Pass on ${item.companyName}`,
              body: (
                <>
                  <strong className="text-ink">{item.companyName}</strong> moves from{" "}
                  <em>{fromLabel}</em> to <em>Passed</em> and leaves the active pipeline. Your
                  reason is stored on the deal and feeds match calibration.
                </>
              ),
              actionLabel: "Pass on this deal",
              reason: { label: "Why pass?", placeholder: "e.g. owner not selling, price expectations, channel dead…" },
            }
          : backwards
            ? {
                title: `Move ${item.companyName} back to ${toLabel}`,
                body: (
                  <>
                    <strong className="text-ink">{item.companyName}</strong> regresses from{" "}
                    <em>{fromLabel}</em> to <em>{toLabel}</em>. The reason is stored on the deal.
                  </>
                ),
                actionLabel: `Move back to ${toLabel}`,
                reason: { label: "Why move back?" },
              }
            : {
                title: `Advance ${item.companyName} to ${toLabel}`,
                body: (
                  <>
                    <strong className="text-ink">{item.companyName}</strong> moves from{" "}
                    <em>{fromLabel}</em> to <em>{toLabel}</em>. Stage changes past Contacted are a
                    human decision — confirm to proceed.
                  </>
                ),
                actionLabel: `Advance to ${toLabel}`,
              },
      );
      if (!res.confirmed) return;
      reason = res.reason;
    }

    setBusyId(item.id);
    try {
      const body: { stage: string; notes?: string } = { stage: target };
      if (reason) {
        const line = stageReasonNote(target, reason, new Date().toISOString());
        body.notes = item.notes ? `${item.notes}\n${line}` : line;
      }
      const res = await fetch(`/api/pipeline/${item.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      setItems((prev) =>
        prev.map((i) =>
          i.id === item.id ? { ...i, stage: target, notes: body.notes ?? i.notes } : i,
        ),
      );
    } catch (err) {
      flash(
        `Moving ${item.companyName} failed — nothing changed (${err instanceof Error ? err.message : "error"})`,
      );
    } finally {
      setBusyId(null);
    }
  }

  /** Deletes confirm per §1.2 — restates the target and the consequence. */
  async function remove(item: PipelineItem) {
    if (busyId !== null) return;
    const res = await confirm({
      title: `Remove ${item.companyName} from the pipeline`,
      body: (
        <>
          Deletes this deal card with its stage and notes. The company itself stays in the
          universe and can be re-added from the screener or its profile.
        </>
      ),
      actionLabel: "Remove deal",
      tone: "danger",
    });
    if (!res.confirmed) return;
    setBusyId(item.id);
    try {
      const resp = await fetch(`/api/pipeline/${item.id}`, { method: "DELETE" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      setItems((prev) => prev.filter((i) => i.id !== item.id));
    } catch {
      flash(`Removing ${item.companyName} failed — nothing changed`);
    } finally {
      setBusyId(null);
    }
  }

  async function saveNotes(id: number) {
    await fetch(`/api/pipeline/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ notes: notesDraft }),
    });
    setNotesFor(null);
    load();
  }

  return (
    <div className="mx-auto max-w-[1400px]">
      <h1 className="text-xl font-bold tracking-tight">Pipeline</h1>
      <p className="mt-0.5 text-sm text-ink-dim">
        Drag deals between stages. {items.length} companies in play.
      </p>

      {note ? (
        <div className="mt-3 w-fit rounded-md border border-flag-gate/30 bg-flag-gate/10 px-3 py-1.5 text-xs text-flag-gate">
          {note}
        </div>
      ) : null}

      {loading ? (
        <div className="flex items-center justify-center gap-2 py-16 text-sm text-ink-dim">
          <Spinner /> Loading board…
        </div>
      ) : items.length === 0 ? (
        <div className="mt-6">
          <EmptyState
            icon={<KanbanSquare size={28} />}
            title="Pipeline is empty"
            body="Add targets from the Screener or a company profile; work them from first contact to close here."
            action={
              <div className="flex flex-col items-center gap-1.5">
                <Link href="/screener" className="text-xs text-accent hover:underline">
                  Open screener →
                </Link>
                <AskAiButton prompt="Show my best-fit targets and propose which ones are worth adding to the pipeline.">
                  Ask the assistant for pipeline candidates
                </AskAiButton>
                <AskAiButton prompt={assistantPrompts.discoverCompanies()} send={false}>
                  Find new companies in the live registries
                </AskAiButton>
              </div>
            }
          />
        </div>
      ) : (
        <div className="mt-6 flex gap-3 overflow-x-auto pb-4">
          {STAGE_ORDER.map((stageId) => {
            const inStage = items.filter((i) => i.stage === stageId);
            return (
              <div
                key={stageId}
                className={cn(
                  "flex w-64 shrink-0 flex-col rounded-xl border border-edge bg-panel/60 transition-colors",
                  overStage === stageId && "border-accent/40 bg-accent/5",
                )}
                onDragOver={(e) => {
                  e.preventDefault();
                  setOverStage(stageId);
                }}
                onDragLeave={() => setOverStage(null)}
                onDrop={(e) => {
                  e.preventDefault();
                  setOverStage(null);
                  const dragged = dragId !== null ? items.find((i) => i.id === dragId) : undefined;
                  if (dragged) void moveTo(dragged, stageId);
                }}
              >
                <div className={cn("rounded-t-xl border-t-2 px-3 py-2.5", STAGE_TONES[stageId])}>
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-wider text-ink-dim">
                      {STAGE_LABELS[stageId]}
                    </span>
                    <span className="tnum rounded-full bg-panel2 px-1.5 py-0.5 text-[10px] text-ink-faint">
                      {inStage.length}
                    </span>
                  </div>
                </div>
                <div className="flex min-h-24 flex-col gap-2 p-2">
                  {inStage.map((item) => (
                    <div
                      key={item.id}
                      draggable={busyId !== item.id}
                      onDragStart={() => setDragId(item.id)}
                      onDragEnd={() => setDragId(null)}
                      className={cn(
                        "cursor-grab rounded-lg border border-edge bg-panel2/70 p-2.5 transition-all active:cursor-grabbing",
                        dragId === item.id && "rotate-1 opacity-60",
                        busyId === item.id && "pointer-events-none opacity-50",
                      )}
                    >
                      <div className="flex items-center gap-1.5">
                        <Link
                          href={`/companies/${item.companyId}`}
                          className="block min-w-0 flex-1 truncate text-[13px] font-medium hover:text-accent"
                        >
                          {countryFlag(item.country)} {item.companyName}
                        </Link>
                        {busyId === item.id ? <Spinner className="size-3 shrink-0" /> : null}
                      </div>
                      <div className="mt-0.5 truncate text-[11px] text-ink-faint">
                        {[item.industryLabel, item.city].filter(Boolean).join(" · ") || "—"}
                      </div>
                      {item.notes && notesFor !== item.id ? (
                        <div className="mt-1.5 line-clamp-2 rounded bg-app/60 px-1.5 py-1 text-[11px] text-ink-dim">
                          {item.notes}
                        </div>
                      ) : null}
                      {notesFor === item.id ? (
                        <div className="mt-1.5">
                          <textarea
                            className="w-full rounded-md border border-edge2 bg-app/70 p-1.5 text-[11px] text-ink focus:border-accent/50 focus:outline-none"
                            rows={3}
                            value={notesDraft}
                            onChange={(e) => setNotesDraft(e.target.value)}
                            placeholder="Call notes, valuation talk, next step…"
                          />
                          <div className="mt-1 flex gap-1">
                            <Button variant="primary" className="px-2 py-0.5 text-[11px]" onClick={() => saveNotes(item.id)}>
                              Save
                            </Button>
                            <Button variant="ghost" className="px-2 py-0.5 text-[11px]" onClick={() => setNotesFor(null)}>
                              Cancel
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <div className="mt-1.5 flex items-center justify-between">
                          <button
                            className="flex items-center gap-1 text-[11px] text-ink-faint hover:text-ink"
                            onClick={() => {
                              setNotesFor(item.id);
                              setNotesDraft(item.notes ?? "");
                            }}
                          >
                            <StickyNote size={11} /> notes
                          </button>
                          <button
                            className="text-ink-faint hover:text-rose2"
                            title="Remove from pipeline"
                            aria-label={`Remove ${item.companyName} from the pipeline`}
                            onClick={() => void remove(item)}
                          >
                            <Trash2 size={11} />
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {confirmDialog}
    </div>
  );
}
