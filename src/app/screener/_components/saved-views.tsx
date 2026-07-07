"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { Bookmark, Check, Pencil, Star, Trash2 } from "lucide-react";
import { Button, Input, Spinner, cn } from "@/components/ui";
import { ConfirmDialog } from "@/components/confirm-dialog";
import {
  normalizeSavedViewState,
  savedViewPayload,
  serializeScreenerParams,
  viewsForScope,
  type SavedViewDto,
  type ScreenerState,
} from "@/lib/screener-params";
import type { ThesisOption } from "./screener";

/**
 * Saved-views toolbar menu (ux charter §3 S7, roadmap R-03b). A saved view
 * is a named bookmark over the S6 URL state — applying one rewrites the
 * URL, which stays the single source of truth. Views are scoped to the
 * active thesis (or the thesis-less context). The trigger shows the active
 * view and a dot when the current URL state has diverged from it.
 * Rename is optimistic (§1.3 allowlist); save/update/default/delete show
 * pending states; delete confirms (§1.2 — destructive).
 */

async function requestJson<T>(url: string, init: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json" },
    ...init,
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

export function SavedViewsMenu({
  state,
  theses,
  views,
  onViewsChange,
  onApply,
  onClearActiveView,
  flash,
}: {
  state: ScreenerState;
  theses: ThesisOption[];
  views: SavedViewDto[];
  onViewsChange: (next: SavedViewDto[]) => void;
  onApply: (view: SavedViewDto, mode: "push" | "replace") => void;
  onClearActiveView: () => void;
  flash: (text: string) => void;
}) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const summaryRef = useRef<HTMLElement>(null);

  const [saveDraft, setSaveDraft] = useState("");
  const [renaming, setRenaming] = useState<{ id: number; draft: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<SavedViewDto | null>(null);

  const scopeViews = useMemo(() => viewsForScope(views, state.thesis), [views, state.thesis]);
  const scopeLabel =
    state.thesis === undefined
      ? "any buy-box"
      : (theses.find((t) => t.id === state.thesis)?.name ?? `buy-box #${state.thesis}`);

  const activeView = useMemo(
    () => (state.view !== undefined ? views.find((v) => v.id === state.view) : undefined),
    [views, state.view],
  );
  // Dirty = the URL's state (or its thesis scope) no longer matches the view.
  const dirty = useMemo(() => {
    if (!activeView) return false;
    if ((activeView.thesisId ?? undefined) !== state.thesis) return true;
    return normalizeSavedViewState(activeView.state) !== normalizeSavedViewState(savedViewPayload(state));
  }, [activeView, state]);

  const closeMenu = useCallback(() => {
    if (detailsRef.current) detailsRef.current.open = false;
    setRenaming(null);
    setError(null);
  }, []);

  // ---------------------------------------------------------------- actions

  const saveCurrent = useCallback(async () => {
    const name = saveDraft.trim();
    if (!name) return;
    setBusy("save");
    setError(null);
    try {
      const { view } = await requestJson<{ view: SavedViewDto }>("/api/views", {
        method: "POST",
        body: JSON.stringify({ name, state: serializeScreenerParams(state).toString() }),
      });
      onViewsChange([...views, view]);
      setSaveDraft("");
      onApply(view, "replace"); // mark it active — same filters, now with view=id
      closeMenu();
      flash(`Saved view “${view.name}” for ${scopeLabel}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Saving the view failed");
    } finally {
      setBusy(null);
    }
  }, [saveDraft, state, views, onViewsChange, onApply, closeMenu, flash, scopeLabel]);

  const updateActive = useCallback(async () => {
    if (!activeView) return;
    setBusy("update");
    setError(null);
    try {
      const { view } = await requestJson<{ view: SavedViewDto }>(`/api/views/${activeView.id}`, {
        method: "PATCH",
        body: JSON.stringify({ state: serializeScreenerParams(state).toString() }),
      });
      onViewsChange(views.map((v) => (v.id === view.id ? view : v)));
      closeMenu();
      flash(`Updated “${view.name}” to the current filters`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Updating the view failed");
    } finally {
      setBusy(null);
    }
  }, [activeView, state, views, onViewsChange, closeMenu, flash]);

  const commitRename = useCallback(async () => {
    if (!renaming) return;
    const target = views.find((v) => v.id === renaming.id);
    const name = renaming.draft.trim();
    setRenaming(null);
    if (!target || !name || name === target.name) return;
    // Optimistic per the §1.3 allowlist — roll back visibly on failure.
    onViewsChange(views.map((v) => (v.id === target.id ? { ...v, name } : v)));
    try {
      const { view } = await requestJson<{ view: SavedViewDto }>(`/api/views/${target.id}`, {
        method: "PATCH",
        body: JSON.stringify({ name }),
      });
      onViewsChange(views.map((v) => (v.id === view.id ? view : v)));
    } catch (err) {
      onViewsChange(views); // restore the pre-rename list
      setError(err instanceof Error ? err.message : "Renaming the view failed");
    }
  }, [renaming, views, onViewsChange]);

  const setDefault = useCallback(
    async (target: SavedViewDto, next: boolean) => {
      setBusy(`default-${target.id}`);
      setError(null);
      try {
        const { view } = await requestJson<{ view: SavedViewDto }>(`/api/views/${target.id}`, {
          method: "PATCH",
          body: JSON.stringify({ isDefault: next }),
        });
        // One default per scope: the server cleared the others — mirror it.
        onViewsChange(
          views.map((v) =>
            v.id === view.id ? view : v.thesisId === view.thesisId ? { ...v, isDefault: false } : v,
          ),
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : "Changing the default failed");
      } finally {
        setBusy(null);
      }
    },
    [views, onViewsChange],
  );

  const deleteView = useCallback(async () => {
    if (!confirmDelete) return;
    setBusy(`delete-${confirmDelete.id}`);
    setError(null);
    try {
      await requestJson<{ ok: boolean }>(`/api/views/${confirmDelete.id}`, { method: "DELETE" });
      onViewsChange(views.filter((v) => v.id !== confirmDelete.id));
      if (state.view === confirmDelete.id) onClearActiveView();
      flash(`Deleted view “${confirmDelete.name}”`);
      setConfirmDelete(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Deleting the view failed");
      setConfirmDelete(null);
    } finally {
      setBusy(null);
    }
  }, [confirmDelete, views, onViewsChange, state.view, onClearActiveView, flash]);

  // -------------------------------------------------------------- rendering

  return (
    <>
      <details ref={detailsRef} className="relative">
        <summary
          ref={summaryRef}
          className="inline-flex cursor-pointer list-none items-center gap-1.5 rounded-md border border-edge2 px-3 py-1.5 text-sm text-ink hover:bg-panel2 [&::-webkit-details-marker]:hidden"
          title="Saved views for the active buy-box"
          aria-label={
            activeView
              ? `Saved views — “${activeView.name}” is active${dirty ? " with unsaved filter changes" : ""}`
              : "Saved views"
          }
        >
          <Bookmark size={13} aria-hidden />
          <span className="max-w-36 truncate">{activeView ? activeView.name : "Views"}</span>
          {dirty ? (
            <span
              className="size-1.5 shrink-0 rounded-full bg-flag-warn"
              title="Current filters differ from this saved view"
            />
          ) : null}
        </summary>

        <div
          className="absolute left-0 top-full z-40 mt-1 w-80 rounded-lg border border-edge2 bg-panel2 p-2 shadow-pop"
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.stopPropagation();
            if (renaming) setRenaming(null);
            else {
              closeMenu();
              summaryRef.current?.focus();
            }
          }}
        >
          <div className="px-1 pb-1 text-[10px] uppercase tracking-wider text-ink-faint">
            Saved views · {scopeLabel}
          </div>

          {scopeViews.length === 0 ? (
            <p className="px-1.5 py-2 text-xs text-ink-dim">
              No saved views for {scopeLabel} yet. Set filters, sort and columns, then save the
              view below to bookmark this exact screen.
            </p>
          ) : (
            <ul aria-label="Saved views">
              {scopeViews.map((v) => {
                const isActive = activeView?.id === v.id;
                if (renaming?.id === v.id) {
                  return (
                    <li key={v.id} className="flex items-center gap-1.5 px-1.5 py-1">
                      <Input
                        autoFocus
                        aria-label={`New name for ${v.name}`}
                        value={renaming.draft}
                        onChange={(e) => setRenaming({ id: v.id, draft: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            void commitRename();
                          }
                        }}
                      />
                      <Button variant="outline" onClick={() => void commitRename()}>
                        Rename
                      </Button>
                    </li>
                  );
                }
                return (
                  <li key={v.id} className="group flex items-center gap-0.5 rounded-md hover:bg-panel">
                    <button
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-1.5 py-1.5 text-left text-sm text-ink-dim outline-offset-1 hover:text-ink focus-visible:outline focus-visible:outline-accent"
                      title={`Apply “${v.name}”`}
                      onClick={() => {
                        onApply(v, "push");
                        closeMenu();
                      }}
                    >
                      <Check
                        size={13}
                        aria-hidden
                        className={cn("shrink-0 text-accent", isActive ? "" : "invisible")}
                      />
                      <span className={cn("truncate", isActive && "font-medium text-ink")}>
                        {v.name}
                      </span>
                      {isActive && dirty ? (
                        <span
                          className="size-1.5 shrink-0 rounded-full bg-flag-warn"
                          title="Current filters differ from this saved view"
                        />
                      ) : null}
                    </button>
                    <button
                      aria-label={
                        v.isDefault
                          ? `Unset ${v.name} as the default view`
                          : `Set ${v.name} as the default view for ${scopeLabel}`
                      }
                      aria-pressed={v.isDefault}
                      title={v.isDefault ? "Default view — applied when this buy-box is selected" : "Make this the default view"}
                      disabled={busy !== null}
                      className={cn(
                        "cursor-pointer rounded p-1 outline-offset-1 focus-visible:outline focus-visible:outline-accent",
                        v.isDefault ? "text-accent" : "text-ink-faint hover:text-ink",
                      )}
                      onClick={() => void setDefault(v, !v.isDefault)}
                    >
                      {busy === `default-${v.id}` ? (
                        <Spinner className="size-3" />
                      ) : (
                        <Star size={13} fill={v.isDefault ? "currentColor" : "none"} />
                      )}
                    </button>
                    <button
                      aria-label={`Rename ${v.name}`}
                      title="Rename"
                      disabled={busy !== null}
                      className="cursor-pointer rounded p-1 text-ink-faint outline-offset-1 hover:text-ink focus-visible:outline focus-visible:outline-accent"
                      onClick={() => setRenaming({ id: v.id, draft: v.name })}
                    >
                      <Pencil size={13} />
                    </button>
                    <button
                      aria-label={`Delete ${v.name}`}
                      title="Delete view"
                      disabled={busy !== null}
                      className="cursor-pointer rounded p-1 text-ink-faint outline-offset-1 hover:text-flag-gate focus-visible:outline focus-visible:outline-accent"
                      onClick={() => setConfirmDelete(v)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          <div className="mt-2 border-t border-edge pt-2">
            {activeView && dirty ? (
              <Button
                variant="outline"
                className="mb-2 w-full justify-center"
                disabled={busy !== null}
                onClick={() => void updateActive()}
              >
                {busy === "update" ? <Spinner className="size-3" /> : <Bookmark size={13} />}
                Update “{activeView.name}” to current filters
              </Button>
            ) : null}
            <form
              className="flex items-center gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                void saveCurrent();
              }}
            >
              <Input
                aria-label="Name for a new saved view"
                placeholder="Save current view as…"
                value={saveDraft}
                onChange={(e) => setSaveDraft(e.target.value)}
              />
              <Button type="submit" variant="primary" disabled={busy !== null || !saveDraft.trim()}>
                {busy === "save" ? <Spinner className="size-3" /> : "Save"}
              </Button>
            </form>
            {error ? (
              <p role="status" className="mt-1.5 px-1 text-xs text-flag-gate">
                {error}
              </p>
            ) : null}
          </div>
        </div>
      </details>

      {/* Delete is destructive (§1.2 matrix: saved-view delete confirms). */}
      <ConfirmDialog
        open={confirmDelete !== null}
        title={`Delete view “${confirmDelete?.name ?? ""}”`}
        actionLabel="Delete view"
        tone="danger"
        busy={busy === `delete-${confirmDelete?.id}`}
        onConfirm={() => void deleteView()}
        onCancel={() => setConfirmDelete(null)}
      >
        Removes this saved view for {scopeLabel}
        {confirmDelete?.isDefault ? " — it is the current default view" : ""}. The filters it
        stores are lost; companies and scores are not affected.
      </ConfirmDialog>
    </>
  );
}
