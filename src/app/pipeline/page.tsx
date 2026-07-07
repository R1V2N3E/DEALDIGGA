"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { KanbanSquare, StickyNote, Trash2 } from "lucide-react";
import { Button, EmptyState, Spinner, cn } from "@/components/ui";
import { countryFlag } from "@/lib/format";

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

const STAGES: { id: string; label: string; tone: string }[] = [
  { id: "identified", label: "Identified", tone: "border-t-zinc-500" },
  { id: "researched", label: "Researched", tone: "border-t-sky-400" },
  { id: "contacted", label: "Contacted", tone: "border-t-violet-400" },
  { id: "in_dialogue", label: "In dialogue", tone: "border-t-amber-400" },
  { id: "loi", label: "LOI", tone: "border-t-orange-400" },
  { id: "diligence", label: "Diligence", tone: "border-t-rose-400" },
  { id: "closed", label: "Closed", tone: "border-t-emerald-400" },
  { id: "passed", label: "Passed", tone: "border-t-zinc-700" },
];

export default function PipelinePage() {
  const [items, setItems] = useState<PipelineItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [dragId, setDragId] = useState<number | null>(null);
  const [overStage, setOverStage] = useState<string | null>(null);
  const [notesFor, setNotesFor] = useState<number | null>(null);
  const [notesDraft, setNotesDraft] = useState("");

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

  async function moveTo(id: number, stage: string) {
    setItems((prev) => prev.map((i) => (i.id === id ? { ...i, stage } : i)));
    await fetch(`/api/pipeline/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ stage }),
    });
    load();
  }

  async function remove(id: number) {
    setItems((prev) => prev.filter((i) => i.id !== id));
    await fetch(`/api/pipeline/${id}`, { method: "DELETE" });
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

      {loading ? (
        <div className="flex items-center justify-center gap-2 py-16 text-sm text-ink-dim">
          <Spinner /> Loading board…
        </div>
      ) : items.length === 0 ? (
        <div className="mt-6">
          <EmptyState
            icon={<KanbanSquare size={28} />}
            title="Pipeline is empty"
            body="Add targets from Discovery or a company profile; work them from first contact to close here."
            action={
              <Link href="/discovery" className="text-xs text-accent hover:underline">
                Open discovery →
              </Link>
            }
          />
        </div>
      ) : (
        <div className="mt-5 flex gap-3 overflow-x-auto pb-4">
          {STAGES.map((stage) => {
            const inStage = items.filter((i) => i.stage === stage.id);
            return (
              <div
                key={stage.id}
                className={cn(
                  "flex w-64 shrink-0 flex-col rounded-xl border border-edge bg-panel/60 transition-colors",
                  overStage === stage.id && "border-accent/40 bg-accent/5",
                )}
                onDragOver={(e) => {
                  e.preventDefault();
                  setOverStage(stage.id);
                }}
                onDragLeave={() => setOverStage(null)}
                onDrop={(e) => {
                  e.preventDefault();
                  setOverStage(null);
                  if (dragId !== null) moveTo(dragId, stage.id);
                }}
              >
                <div className={cn("rounded-t-xl border-t-2 px-3 py-2.5", stage.tone)}>
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-wider text-ink-dim">
                      {stage.label}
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
                      draggable
                      onDragStart={() => setDragId(item.id)}
                      onDragEnd={() => setDragId(null)}
                      className={cn(
                        "cursor-grab rounded-lg border border-edge bg-panel2/70 p-2.5 transition-all active:cursor-grabbing",
                        dragId === item.id && "rotate-1 opacity-60",
                      )}
                    >
                      <Link
                        href={`/companies/${item.companyId}`}
                        className="block truncate text-[13px] font-medium hover:text-accent"
                      >
                        {countryFlag(item.country)} {item.companyName}
                      </Link>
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
                            onClick={() => remove(item.id)}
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
    </div>
  );
}
