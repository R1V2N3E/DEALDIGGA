"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  Columns3,
  Download,
  Eye,
  EyeOff,
  KanbanSquare,
  Link as LinkIcon,
  Rows3,
  Rows4,
  Search,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import { Button, EmptyState, Input, Select, Spinner, cn } from "@/components/ui";
import { AskAiButton } from "@/components/assistant/ask-ai";
import { DataTable } from "@/components/data-table";
import {
  ActiveFilterChips,
  FacetGroup,
  FilterRail,
  RangeGroup,
  type FilterChip,
} from "@/components/filter-rail";
import { ScanButton } from "@/components/scan-button";
import { countryName } from "@/lib/format";
import {
  COLUMN_SETS,
  COLUMN_SET_IDS,
  EMPLOYEE_BANDS,
  OWNER_AGE_BANDS,
  PROFIT_BANDS,
  SCREENER_STATUSES,
  TIERS,
  activeFilterCount,
  columnsForSet,
  parseScreenerParams,
  savedViewHref,
  screenerQueryKey,
  serializeScreenerParams,
  type SavedViewDto,
  type ScreenerFacets,
  type ScreenerResponse,
  type ScreenerRow,
  type ScreenerSortId,
  type ScreenerState,
} from "@/lib/screener-params";
import { assistantPrompts, openAssistant } from "@/lib/assistant";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { buildScreenerColumns, ScoreBreakdown } from "./columns";
import { SavedViewsMenu } from "./saved-views";

const PAGE = 80;
const EXPANDED_HEIGHT = 280;
/** Sorts whose first click most usefully starts descending. */
const DESC_FIRST = new Set<ScreenerSortId>([
  "dealScore", "raw", "aq", "cp", "so", "dc", "employees", "profit", "revenue",
  "ebitda", "margin", "equityRatio", "flags", "ownerAge", "recent", "trend",
  "marginPeers", "leverage", "successor", "forSale", "stagnation", "channel",
  "patents", "rnd", "certs", "niche", "story", "resonance",
]);

export interface ThesisOption {
  id: number;
  name: string;
}

interface Cache {
  key: string;
  pages: Map<number, ScreenerRow[]>;
}

async function fetchSlice(
  state: ScreenerState,
  offset: number,
  withFacets: boolean,
  signal: AbortSignal,
): Promise<ScreenerResponse> {
  const sp = serializeScreenerParams(state);
  sp.set("limit", String(PAGE));
  sp.set("offset", String(offset));
  if (withFacets) sp.set("facets", "1");
  const res = await fetch(`/api/companies?${sp.toString()}`, { signal });
  if (!res.ok) throw new Error(`Loading companies failed (HTTP ${res.status})`);
  return (await res.json()) as ScreenerResponse;
}

export function Screener({
  initialState,
  initialData,
  theses,
  initialViews,
}: {
  initialState: ScreenerState;
  initialData: ScreenerResponse;
  theses: ThesisOption[];
  initialViews: SavedViewDto[];
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const state = useMemo(
    () => parseScreenerParams(new URLSearchParams(searchParams.toString())),
    [searchParams],
  );
  const stateKey = screenerQueryKey(state);

  // ---------------------------------------------------------- URL updates

  const updateState = useCallback(
    (patch: Partial<ScreenerState>, mode: "push" | "replace" = "push") => {
      const next = { ...state, ...patch };
      const sp = serializeScreenerParams(next);
      const url = sp.size > 0 ? `${pathname}?${sp.toString()}` : pathname;
      // Shallow history updates keep fetching client-side (S6/S9); Next's
      // useSearchParams tracks pushState/replaceState natively.
      if (mode === "push") window.history.pushState(null, "", url);
      else window.history.replaceState(null, "", url);
    },
    [state, pathname],
  );

  // ---------------------------------------------------------- saved views

  const [views, setViews] = useState<SavedViewDto[]>(initialViews);

  /**
   * Applying a view = rewriting the URL from its stored S6 state (plus the
   * row's thesis scope and the view marker). The URL stays the single
   * source of truth — the state memo above re-derives everything from it.
   */
  const applyView = useCallback((view: SavedViewDto, mode: "push" | "replace") => {
    const url = savedViewHref(view);
    if (mode === "push") window.history.pushState(null, "", url);
    else window.history.replaceState(null, "", url);
  }, []);

  const onThesisChange = useCallback(
    (raw: string) => {
      const target = raw ? Number(raw) : undefined;
      // A thesis's default view applies on selection (S7); the URL then
      // carries the full state, so it stays reproducible and shareable.
      const def = views.find((v) => (v.thesisId ?? undefined) === target && v.isDefault);
      if (def) applyView(def, "push");
      else updateState({ thesis: target, view: undefined }, "push");
    },
    [views, applyView, updateState],
  );

  // ------------------------------------------------------------- row data

  const [cache, setCache] = useState<Cache>(() => ({
    key: screenerQueryKey(initialState),
    pages: new Map([[0, initialData.items]]),
  }));
  const [total, setTotal] = useState(initialData.total);
  const [facets, setFacets] = useState<ScreenerFacets | undefined>(initialData.facets);
  const [initialLoading, setInitialLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const inflight = useRef(new Set<number>());
  /** Query key of the last reload issued (guards the URL-change effect). */
  const requestedKeyRef = useRef(screenerQueryKey(initialState));

  const reload = useCallback((target: ScreenerState) => {
    abortRef.current?.abort();
    const ctl = new AbortController();
    abortRef.current = ctl;
    const key = screenerQueryKey(target);
    inflight.current.clear();
    setCache({ key, pages: new Map() });
    setInitialLoading(true);
    setLoadError(null);
    fetchSlice(target, 0, true, ctl.signal)
      .then((res) => {
        setCache({ key, pages: new Map([[0, res.items]]) });
        setTotal(res.total);
        setFacets(res.facets);
        setInitialLoading(false);
      })
      .catch((err: unknown) => {
        if (ctl.signal.aborted) return;
        setInitialLoading(false);
        setLoadError(err instanceof Error ? err.message : "Loading companies failed");
      });
  }, []);

  useEffect(() => {
    if (requestedKeyRef.current === stateKey) return;
    requestedKeyRef.current = stateKey;
    reload(state);
  }, [stateKey, state, reload]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const getRow = useCallback(
    (index: number): ScreenerRow | undefined =>
      cache.pages.get(Math.floor(index / PAGE))?.[index % PAGE],
    [cache],
  );

  const onVisibleRange = useCallback(
    (start: number, end: number) => {
      const firstPage = Math.floor(start / PAGE);
      const lastPage = Math.floor(end / PAGE);
      for (let p = firstPage; p <= lastPage; p++) {
        if (cache.pages.has(p) || inflight.current.has(p)) continue;
        inflight.current.add(p);
        const key = cache.key;
        fetchSlice(state, p * PAGE, false, abortRef.current?.signal ?? new AbortController().signal)
          .then((res) => {
            setCache((prev) => {
              if (prev.key !== key) return prev;
              const pages = new Map(prev.pages);
              pages.set(p, res.items);
              return { key: prev.key, pages };
            });
            setTotal(res.total);
          })
          .catch((err: unknown) => {
            if (err instanceof DOMException && err.name === "AbortError") return;
            setLoadError(err instanceof Error ? err.message : "Loading companies failed");
          })
          .finally(() => inflight.current.delete(p));
      }
    },
    [cache, state],
  );

  const loadedRows = useMemo(() => {
    const rows: ScreenerRow[] = [];
    for (const page of cache.pages.values()) rows.push(...page);
    return rows;
  }, [cache]);

  /** Patch cached rows (watch/pipeline results) immutably + re-render. */
  const patchRows = useCallback(
    (ids: Set<number>, patch: (row: ScreenerRow) => ScreenerRow) => {
      setCache((prev) => {
        const pages = new Map(prev.pages);
        for (const [p, page] of pages) {
          if (page.some((r) => ids.has(r.id))) {
            pages.set(p, page.map((r) => (ids.has(r.id) ? patch({ ...r }) : r)));
          }
        }
        return { key: prev.key, pages };
      });
    },
    [],
  );

  // ------------------------------------------------- selection, focus, etc.

  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const anchorRef = useRef<number | null>(null);
  const [focusIndex, setFocusIndex] = useState(-1);
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set());

  const onRowCheckbox = useCallback(
    (index: number, shiftKey: boolean) => {
      const row = getRow(index);
      if (!row) return;
      setSelected((prev) => {
        const next = new Set(prev);
        if (shiftKey && anchorRef.current !== null) {
          const [lo, hi] = [Math.min(anchorRef.current, index), Math.max(anchorRef.current, index)];
          for (let i = lo; i <= hi; i++) {
            const r = getRow(i);
            if (r) next.add(r.id);
          }
        } else if (next.has(row.id)) {
          next.delete(row.id);
        } else {
          next.add(row.id);
        }
        return next;
      });
      anchorRef.current = index;
      setFocusIndex(index);
    },
    [getRow],
  );

  const allLoadedSelected =
    loadedRows.length > 0 && loadedRows.every((r) => selected.has(r.id));
  const onToggleSelectAll = useCallback(() => {
    setSelected((prev) => {
      if (loadedRows.length > 0 && loadedRows.every((r) => prev.has(r.id))) return new Set();
      return new Set(loadedRows.map((r) => r.id));
    });
  }, [loadedRows]);

  const onToggleExpand = useCallback((key: number) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const clearSelection = useCallback(() => {
    setSelected(new Set());
    anchorRef.current = null;
  }, []);

  const openRow = useCallback(
    (row: ScreenerRow) => router.push(`/companies/${row.id}`),
    [router],
  );

  // ------------------------------------------------------------- search "/"

  const searchRef = useRef<HTMLInputElement>(null);
  const [qDraft, setQDraft] = useState(state.q);
  // Adjust-during-render pattern: resync the draft when the URL's q changes
  // underneath us (back/forward, chip removal) without an effect.
  const [syncedQ, setSyncedQ] = useState(state.q);
  if (syncedQ !== state.q) {
    setSyncedQ(state.q);
    setQDraft(state.q);
  }
  useEffect(() => {
    if (qDraft === state.q) return;
    const t = setTimeout(() => updateState({ q: qDraft }, "replace"), 250);
    return () => clearTimeout(t);
  }, [qDraft, state.q, updateState]);

  // `/` is handled by the global keymap (command-palette.tsx): it focuses
  // the input marked data-global-search below (§1.1).

  // ---------------------------------------------------- j/k from anywhere
  // R-01 additive wiring: the DataTable owns j/k/x/e/Enter once focused;
  // this bootstrap lets the first j/k press reach the grid from anywhere on
  // the page — it focuses the grid and applies the same move.

  const tableWrapRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.key !== "j" && e.key !== "k") || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest("input, textarea, select, [contenteditable], [role='grid']")) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      const grid = tableWrapRef.current?.querySelector<HTMLElement>('[role="grid"]');
      if (!grid || total === 0) return;
      e.preventDefault();
      grid.focus();
      const delta = e.key === "j" ? 1 : -1;
      setFocusIndex((prev) => Math.min(total - 1, Math.max(0, (prev < 0 ? -1 : prev) + delta)));
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [total]);

  // ------------------------------------------------------------ bulk actions

  const [note, setNote] = useState<string | null>(null);
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flash = useCallback((text: string) => {
    setNote(text);
    if (noteTimer.current) clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => setNote(null), 5000);
  }, []);

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [confirmAdd, setConfirmAdd] = useState<number[] | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportScores, setExportScores] = useState(false);

  const selectedIds = useMemo(() => [...selected], [selected]);
  const selectedLoaded = useMemo(
    () => loadedRows.filter((r) => selected.has(r.id)),
    [loadedRows, selected],
  );
  const allSelectedWatched =
    selectedLoaded.length > 0 && selectedLoaded.every((r) => r.watched);

  const addToPipeline = useCallback(
    async (ids: number[]) => {
      setBusyAction("pipeline");
      try {
        const res = await fetch("/api/pipeline", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ companyIds: ids, thesisId: state.thesis }),
        });
        const data = (await res.json()) as { added?: number; item?: unknown; error?: string };
        if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
        const added = data.added ?? (data.item ? 1 : 0);
        patchRows(new Set(ids), (row) => ({
          ...row,
          pipelineStage: row.pipelineStage ?? "identified",
        }));
        flash(`Added ${added} ${added === 1 ? "company" : "companies"} to the pipeline${ids.length - added > 0 ? ` (${ids.length - added} already there)` : ""}`);
        clearSelection();
      } catch (err) {
        flash(err instanceof Error ? err.message : "Adding to pipeline failed");
      } finally {
        setBusyAction(null);
        setConfirmAdd(null);
      }
    },
    [state.thesis, patchRows, flash, clearSelection],
  );

  const requestAddToPipeline = useCallback(
    (ids: number[]) => {
      if (ids.length === 0) return;
      // Bulk actions on >25 rows confirm with the count (S8).
      if (ids.length > 25) setConfirmAdd(ids);
      else void addToPipeline(ids);
    },
    [addToPipeline],
  );

  const toggleWatch = useCallback(async () => {
    const ids = selectedIds;
    if (ids.length === 0) return;
    const watching = !allSelectedWatched;
    // Watch/unwatch is on the §1.3 optimistic allowlist — apply, then roll
    // back visibly if the server rejects.
    patchRows(new Set(ids), (row) => ({ ...row, watched: watching || undefined }));
    try {
      const res = await fetch("/api/watchlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(watching ? { add: ids } : { remove: ids }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      flash(`${watching ? "Watching" : "Stopped watching"} ${ids.length} ${ids.length === 1 ? "company" : "companies"}`);
    } catch {
      patchRows(new Set(ids), (row) => ({ ...row, watched: !watching || undefined }));
      flash("Updating the watchlist failed — change rolled back");
    }
  }, [selectedIds, allSelectedWatched, patchRows, flash]);

  const runExport = useCallback(async () => {
    setBusyAction("export");
    try {
      const res = await fetch("/api/companies/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ids: selectedIds,
          thesisId: state.thesis,
          includeScores: exportScores,
          filters: serializeScreenerParams(state).toString(),
        }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      const blob = await res.blob();
      const disposition = res.headers.get("Content-Disposition") ?? "";
      const filename = /filename="([^"]+)"/.exec(disposition)?.[1] ?? "dealdigga-export.csv";
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      flash(`Exported ${selectedIds.length} rows to ${filename} (audit-logged)`);
      setExportOpen(false);
    } catch (err) {
      flash(err instanceof Error ? err.message : "Export failed");
    } finally {
      setBusyAction(null);
    }
  }, [selectedIds, exportScores, state, flash]);

  const onAddShortcut = useCallback(() => {
    const ids = selectedIds.length > 0 ? selectedIds : (() => {
      const row = focusIndex >= 0 ? getRow(focusIndex) : undefined;
      return row ? [row.id] : [];
    })();
    requestAddToPipeline(ids);
  }, [selectedIds, focusIndex, getRow, requestAddToPipeline]);

  // ------------------------------------------------- NL filter box (R-09)
  // The agent translates intent into real screener filters; the panel
  // navigates to the resulting URL state on completion (S6 stays the source
  // of truth). No AI logic here — the assistant owns the run.

  const [question, setQuestion] = useState("");
  // Honest hand-off state (U6): the run streams in the assistant panel; the
  // box acknowledges the hand-off briefly instead of pretending to think.
  const [handedOff, setHandedOff] = useState(false);

  const askAgent = useCallback(() => {
    const text = question.trim();
    if (!text) return;
    openAssistant({ prompt: assistantPrompts.screenFromText(text), send: true, mode: "screen" });
    setQuestion("");
    setHandedOff(true);
    window.setTimeout(() => setHandedOff(false), 4000);
  }, [question]);

  // ------------------------------------------------------------ facet chips

  const toggleIn = useCallback(
    (key: "countries" | "sectors" | "statuses" | "profitBands" | "ownerAgeBands" | "empBands" | "flags") =>
      (value: string) => {
        const list = state[key];
        const next = list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
        updateState({ [key]: next } as Partial<ScreenerState>, "push");
      },
    [state, updateState],
  );
  const toggleTier = useCallback(
    (value: string) => {
      const list = state.tiers;
      const t = value as (typeof TIERS)[number];
      updateState({ tiers: list.includes(t) ? list.filter((v) => v !== t) : [...list, t] }, "push");
    },
    [state.tiers, updateState],
  );

  const chips = useMemo<FilterChip[]>(() => {
    const c: FilterChip[] = [];
    const rm = (patch: Partial<ScreenerState>) => () => updateState(patch, "push");
    if (state.q) c.push({ key: "q", label: `Name ~ "${state.q}"`, onRemove: rm({ q: "" }) });
    for (const v of state.countries)
      c.push({ key: `c-${v}`, label: countryName(v), onRemove: () => toggleIn("countries")(v) });
    for (const v of state.sectors)
      c.push({
        key: `s-${v}`,
        label: facets?.sector.find((o) => o.value === v)?.label ?? `Division ${v}`,
        onRemove: () => toggleIn("sectors")(v),
      });
    for (const v of state.statuses)
      c.push({
        key: `st-${v}`,
        label: SCREENER_STATUSES.find((s) => s.id === v)?.label ?? v,
        onRemove: () => toggleIn("statuses")(v),
      });
    for (const v of state.tiers) c.push({ key: `t-${v}`, label: `Tier ${v}`, onRemove: () => toggleTier(v) });
    if (state.scoreMin !== undefined || state.scoreMax !== undefined)
      c.push({
        key: "score",
        label: `DealScore ${state.scoreMin ?? 0}–${state.scoreMax ?? 100}`,
        onRemove: rm({ scoreMin: undefined, scoreMax: undefined }),
      });
    if (state.dcMin !== undefined || state.dcMax !== undefined)
      c.push({
        key: "dc",
        label: `DC ${(state.dcMin ?? 0).toFixed(2)}–${(state.dcMax ?? 1).toFixed(2)}`,
        onRemove: rm({ dcMin: undefined, dcMax: undefined }),
      });
    for (const v of state.profitBands)
      c.push({
        key: `p-${v}`,
        label: `Profit: ${PROFIT_BANDS.find((b) => b.id === v)?.label ?? v}`,
        onRemove: () => toggleIn("profitBands")(v),
      });
    for (const v of state.ownerAgeBands)
      c.push({
        key: `a-${v}`,
        label: `Owner age: ${OWNER_AGE_BANDS.find((b) => b.id === v)?.label ?? v}`,
        onRemove: () => toggleIn("ownerAgeBands")(v),
      });
    for (const v of state.empBands)
      c.push({
        key: `e-${v}`,
        label: `Employees: ${EMPLOYEE_BANDS.find((b) => b.id === v)?.label ?? v}`,
        onRemove: () => toggleIn("empBands")(v),
      });
    for (const v of state.flags)
      c.push({
        key: `f-${v}`,
        label: facets?.flag.find((o) => o.value === v)?.label ?? v,
        onRemove: () => toggleIn("flags")(v),
      });
    return c;
  }, [state, facets, updateState, toggleIn, toggleTier]);

  const clearAllFilters = useCallback(() => {
    updateState(
      {
        q: "",
        countries: [],
        sectors: [],
        statuses: [],
        tiers: [],
        scoreMin: undefined,
        scoreMax: undefined,
        dcMin: undefined,
        dcMax: undefined,
        profitBands: [],
        ownerAgeBands: [],
        empBands: [],
        flags: [],
      },
      "push",
    );
    setQDraft("");
  }, [updateState]);

  // --------------------------------------------------------------- sorting

  const onSortClick = useCallback(
    (sortId: string) => {
      const id = sortId as ScreenerSortId;
      if (state.sort === id) {
        updateState({ dir: state.dir === "asc" ? "desc" : "asc" }, "push");
      } else {
        updateState({ sort: id, dir: DESC_FIRST.has(id) ? "desc" : "asc" }, "push");
      }
    },
    [state.sort, state.dir, updateState],
  );

  // --------------------------------------------------------------- columns

  const columnMeta = useMemo(() => columnsForSet(state.set, state.cols), [state.set, state.cols]);
  const columns = useMemo(
    () => buildScreenerColumns(columnMeta, state.density, { onToggleExpand }),
    [columnMeta, state.density, onToggleExpand],
  );
  const rowHeight = state.density === "compact" ? 32 : 40;

  const [filtersOpen, setFiltersOpen] = useState(false);

  const bandOptions = (bands: typeof PROFIT_BANDS, counts?: { value: string; count: number }[]) =>
    bands.map((b) => ({
      value: b.id,
      label: b.label,
      count: counts?.find((o) => o.value === b.id)?.count ?? 0,
    }));

  const rail = (
    <FilterRail onClearAll={clearAllFilters} activeCount={activeFilterCount(state)}>
      <FacetGroup
        label="Status"
        options={SCREENER_STATUSES.map((s) => ({
          value: s.id,
          label: s.label,
          count: facets?.status.find((o) => o.value === s.id)?.count ?? 0,
        }))}
        selected={state.statuses}
        onToggle={toggleIn("statuses")}
      />
      <FacetGroup
        label="Tier"
        options={TIERS.map((t) => ({
          value: t,
          label: `Tier ${t}`,
          count: facets?.tier.find((o) => o.value === t)?.count ?? 0,
        }))}
        selected={state.tiers}
        onToggle={toggleTier}
      />
      <RangeGroup
        label="DealScore"
        min={state.scoreMin}
        max={state.scoreMax}
        placeholderMin="0"
        placeholderMax="100"
        step={1}
        onCommit={(min, max) => updateState({ scoreMin: min, scoreMax: max }, "push")}
      />
      <RangeGroup
        label="DataConfidence"
        min={state.dcMin}
        max={state.dcMax}
        placeholderMin="0.00"
        placeholderMax="1.00"
        step={0.05}
        onCommit={(min, max) => updateState({ dcMin: min, dcMax: max }, "push")}
      />
      <FacetGroup
        label="Country"
        options={(facets?.country ?? []).map((o) => ({
          value: o.value,
          label: `${countryName(o.value)} (${o.value})`,
          count: o.count,
        }))}
        selected={state.countries}
        onToggle={toggleIn("countries")}
      />
      <FacetGroup
        label="Industry"
        options={(facets?.sector ?? []).map((o) => ({
          value: o.value,
          label: o.label ?? o.value,
          count: o.count,
        }))}
        selected={state.sectors}
        onToggle={toggleIn("sectors")}
      />
      <FacetGroup
        label="Profit band"
        options={bandOptions(PROFIT_BANDS, facets?.profit)}
        selected={state.profitBands}
        onToggle={toggleIn("profitBands")}
        defaultOpen={false}
      />
      <FacetGroup
        label="Owner age"
        options={bandOptions(OWNER_AGE_BANDS, facets?.age)}
        selected={state.ownerAgeBands}
        onToggle={toggleIn("ownerAgeBands")}
        defaultOpen={false}
      />
      <FacetGroup
        label="Employees"
        options={bandOptions(EMPLOYEE_BANDS, facets?.emp)}
        selected={state.empBands}
        onToggle={toggleIn("empBands")}
        defaultOpen={false}
      />
      <FacetGroup
        label="Flags"
        options={(facets?.flag ?? []).map((o) => ({
          value: o.value,
          label: o.label ?? o.value,
          count: o.count,
        }))}
        selected={state.flags}
        onToggle={toggleIn("flags")}
        defaultOpen={false}
      />
    </FilterRail>
  );

  const noFiltersActive = activeFilterCount(state) === 0;

  return (
    <div className="flex h-[calc(100vh-3rem)] flex-col gap-3">
      {/* Toolbar (S1) */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="mr-2">
          <h1 className="text-xl font-bold tracking-tight">Screener</h1>
          <p className="tnum mt-0.5 text-xs text-ink-dim">
            {initialLoading ? "Counting…" : `${total.toLocaleString("en-GB")} ${total === 1 ? "company" : "companies"} match`}
          </p>
        </div>
        <Button
          variant="outline"
          className="lg:hidden"
          aria-expanded={filtersOpen}
          onClick={() => setFiltersOpen((v) => !v)}
        >
          <SlidersHorizontal size={13} /> Filters
          {activeFilterCount(state) > 0 ? (
            <span className="tnum rounded-full bg-accent/15 px-1.5 text-[10px] font-semibold text-accent">
              {activeFilterCount(state)}
            </span>
          ) : null}
        </Button>
        <Select
          aria-label="Thesis"
          value={state.thesis?.toString() ?? ""}
          onChange={(e) => onThesisChange(e.target.value)}
        >
          <option value="">Best score (any buy-box)</option>
          {theses.map((t) => (
            <option key={t.id} value={t.id}>
              Buy-box: {t.name}
            </option>
          ))}
        </Select>
        {/* Column-set tabs (S3) */}
        <div role="tablist" aria-label="Column set" className="flex items-center rounded-md border border-edge2 p-0.5">
          {COLUMN_SET_IDS.map((id) => (
            <button
              key={id}
              role="tab"
              aria-selected={state.set === id}
              onClick={() => updateState({ set: id, cols: undefined }, "push")}
              className={cn(
                "cursor-pointer rounded-[4px] px-2.5 py-1 text-xs font-medium outline-offset-1 transition-colors focus-visible:outline focus-visible:outline-accent",
                state.set === id ? "bg-accent/15 text-accent" : "text-ink-dim hover:text-ink",
              )}
            >
              {COLUMN_SETS[id].label}
            </button>
          ))}
        </div>
        {/* Saved views (S7) */}
        <SavedViewsMenu
          state={state}
          theses={theses}
          views={views}
          onViewsChange={setViews}
          onApply={applyView}
          onClearActiveView={() => updateState({ view: undefined }, "replace")}
          flash={flash}
        />
        <details className="relative">
          <summary
            className="inline-flex cursor-pointer list-none items-center gap-1.5 rounded-md border border-edge2 px-3 py-1.5 text-sm text-ink hover:bg-panel2 [&::-webkit-details-marker]:hidden"
            title="Add or remove columns of this set"
          >
            <Columns3 size={13} /> Columns
          </summary>
          <div className="absolute right-0 top-full z-40 mt-1 w-56 rounded-lg border border-edge2 bg-panel2 p-2 shadow-pop">
            <div className="px-1 pb-1 text-[10px] uppercase tracking-wider text-ink-faint">
              {COLUMN_SETS[state.set].label} columns · DealScore + DC stay pinned
            </div>
            {COLUMN_SETS[state.set].columns.map((c) => {
              const visible = state.cols === undefined || state.cols.includes(c.id);
              return (
                <label key={c.id} className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-sm text-ink-dim hover:bg-panel">
                  <input
                    type="checkbox"
                    className="size-3.5 accent-[var(--accent)]"
                    checked={visible}
                    onChange={() => {
                      const all = COLUMN_SETS[state.set].columns.map((x) => x.id);
                      const cur = state.cols ?? all;
                      const next = visible ? cur.filter((x) => x !== c.id) : all.filter((x) => cur.includes(x) || x === c.id);
                      updateState({ cols: next.length === all.length ? undefined : next }, "push");
                    }}
                  />
                  {c.label}
                </label>
              );
            })}
          </div>
        </details>
        <div className="relative min-w-44 flex-1 md:max-w-64">
          <Search size={13} aria-hidden className="absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-faint" />
          <Input
            ref={searchRef}
            data-global-search
            className="pl-8"
            placeholder="Filter by name or registry key… ( / )"
            aria-label="Filter by name or registry key"
            value={qDraft}
            onChange={(e) => setQDraft(e.target.value)}
          />
        </div>
        <Button
          variant="ghost"
          title={state.density === "compact" ? "Comfortable rows" : "Compact rows"}
          aria-label={state.density === "compact" ? "Switch to comfortable rows" : "Switch to compact rows"}
          onClick={() =>
            updateState({ density: state.density === "compact" ? "default" : "compact" }, "replace")
          }
        >
          {state.density === "compact" ? <Rows3 size={14} /> : <Rows4 size={14} />}
        </Button>
        <Button
          variant="ghost"
          title="Copy a shareable link to this exact view"
          onClick={() => {
            void navigator.clipboard.writeText(window.location.href);
            flash("View link copied — the URL reproduces filters, sort and columns");
          }}
        >
          <LinkIcon size={13} /> Copy view
        </Button>
        {state.thesis !== undefined ? <ScanButton thesisId={state.thesis} variant="outline" /> : null}
      </div>

      {/* NL filter authoring (R-09) + active filters */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex min-w-64 flex-1 items-center gap-2 md:max-w-xl">
          <Sparkles size={14} aria-hidden className="shrink-0 text-accent" />
          <Input
            placeholder='Describe a screen: "plumbing companies in Norway, owner 60+"'
            aria-label="Describe a screen in natural language"
            title="The assistant translates this into screener filters and applies them as URL state"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && askAgent()}
          />
          <Button variant="outline" onClick={askAgent} disabled={!question.trim()}>
            Ask
          </Button>
          {handedOff ? (
            <span className="anim-fade-in shrink-0 text-[11px] text-ink-faint" role="status">
              Translating in the assistant panel — filters apply when it finishes
            </span>
          ) : null}
        </div>
        <ActiveFilterChips chips={chips} />
      </div>

      {loadError ? (
        <div className="flex items-center gap-3 rounded-md border border-flag-gate/30 bg-flag-gate/10 px-3 py-2 text-sm text-flag-gate">
          {loadError}
          <Button variant="outline" className="ml-auto" onClick={() => reload(state)}>
            Retry
          </Button>
        </div>
      ) : null}

      {/* Rail + table */}
      <div className="flex min-h-0 flex-1 gap-3">
        <aside className="hidden w-60 shrink-0 lg:block">{rail}</aside>
        {filtersOpen ? (
          <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-label="Filters">
            <div className="absolute inset-0 bg-scrim" onClick={() => setFiltersOpen(false)} />
            <div className="absolute inset-y-0 left-0 flex w-72 flex-col bg-app p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-sm font-semibold">Filters</span>
                <Button variant="ghost" aria-label="Close filters" onClick={() => setFiltersOpen(false)}>
                  <X size={14} />
                </Button>
              </div>
              <div className="min-h-0 flex-1">{rail}</div>
            </div>
          </div>
        ) : null}

        <div ref={tableWrapRef} className="relative min-w-0 flex-1">
          <DataTable<ScreenerRow>
            columns={columns}
            rowCount={initialLoading ? 0 : total}
            getRow={getRow}
            rowKey={(r) => r.id}
            rowHeight={rowHeight}
            expandedHeight={EXPANDED_HEIGHT}
            sort={{ id: state.sort, dir: state.dir }}
            onSortClick={onSortClick}
            selected={selected}
            onRowCheckbox={onRowCheckbox}
            onToggleSelectAll={onToggleSelectAll}
            allLoadedSelected={allLoadedSelected}
            focusIndex={focusIndex}
            onFocusIndex={setFocusIndex}
            expandedKeys={expanded}
            onToggleExpand={onToggleExpand}
            renderExpanded={(row) => <ScoreBreakdown row={row} />}
            onOpenRow={openRow}
            onEscape={clearSelection}
            onAddShortcut={onAddShortcut}
            onVisibleRange={onVisibleRange}
            loadingInitial={initialLoading}
            ariaLabel="Company screener"
            emptyState={
              noFiltersActive ? (
                <EmptyState
                  title="No companies ingested yet"
                  body="The universe is empty because no registry scan has run. Create a buy-box and scan — live registry data lands here, never samples."
                  action={
                    <div className="flex flex-col items-center gap-1.5">
                      {state.thesis !== undefined ? (
                        <ScanButton thesisId={state.thesis} variant="primary" />
                      ) : (
                        <Button variant="primary" onClick={() => router.push("/theses")}>
                          Create a buy-box
                        </Button>
                      )}
                      <AskAiButton prompt={assistantPrompts.discoverCompanies()} send={false}>
                        Find new companies in the live registries
                      </AskAiButton>
                    </div>
                  }
                />
              ) : (
                <EmptyState
                  title="No companies match these filters"
                  body="Every active filter is shown above — remove one, clear them all, or search the public registries live for companies that are not in your database yet."
                  action={
                    <div className="flex flex-col items-center gap-1.5">
                      <Button variant="primary" onClick={clearAllFilters}>
                        Clear all filters
                      </Button>
                      <AskAiButton prompt={assistantPrompts.discoverCompanies()} send={false}>
                        Find new companies in the live registries
                      </AskAiButton>
                      <AskAiButton prompt="Screen the universe for: " send={false} mode="screen">
                        Describe the screen to the assistant instead
                      </AskAiButton>
                    </div>
                  }
                />
              )
            }
          />

          {/* Floating bulk action bar (S8) */}
          {selected.size > 0 ? (
            <div className="absolute inset-x-0 bottom-3 z-40 mx-auto flex w-fit max-w-full flex-wrap items-center gap-2 rounded-lg border border-edge2 bg-panel2 px-3 py-2 shadow-modal">
              <span className="tnum text-sm font-medium">
                {selected.size} selected
              </span>
              <Button
                variant="outline"
                disabled={busyAction !== null}
                onClick={() => requestAddToPipeline(selectedIds)}
                title="Add selected companies to the pipeline (a)"
              >
                {busyAction === "pipeline" ? <Spinner className="size-3" /> : <KanbanSquare size={13} />}
                Add to pipeline
              </Button>
              <Button variant="outline" disabled={busyAction !== null} onClick={() => void toggleWatch()}>
                {allSelectedWatched ? <EyeOff size={13} /> : <Eye size={13} />}
                {allSelectedWatched ? "Unwatch" : "Watch"}
              </Button>
              <Button
                variant="outline"
                disabled={busyAction !== null}
                onClick={() => {
                  setExportScores(false);
                  setExportOpen(true);
                }}
              >
                <Download size={13} /> Export CSV
              </Button>
              <Button variant="ghost" onClick={clearSelection} title="Clear selection (Esc)">
                <X size={13} /> Clear
              </Button>
            </div>
          ) : null}

          {note ? (
            <div className="absolute inset-x-0 top-2 z-40 mx-auto w-fit max-w-full rounded-md border border-edge2 bg-panel2 px-3 py-1.5 text-xs text-ink-dim shadow-pop">
              {note}
            </div>
          ) : null}
        </div>
      </div>

      {/* Bulk add confirm (S8: >25 rows) */}
      <ConfirmDialog
        open={confirmAdd !== null}
        title={`Add ${confirmAdd?.length ?? 0} companies to the pipeline`}
        actionLabel={`Add ${confirmAdd?.length ?? 0} companies`}
        busy={busyAction === "pipeline"}
        onConfirm={() => confirmAdd && void addToPipeline(confirmAdd)}
        onCancel={() => setConfirmAdd(null)}
      >
        Each company enters the pipeline at the <em>identified</em> stage
        {state.thesis !== undefined ? " under the selected buy-box" : ""}. Companies already in the
        pipeline are skipped.
      </ConfirmDialog>

      {/* Export confirm (security charter §7.4) */}
      <ConfirmDialog
        open={exportOpen}
        title={`Export ${selectedIds.length} rows to CSV`}
        actionLabel={`Export ${selectedIds.length} rows`}
        busy={busyAction === "export"}
        onConfirm={() => void runExport()}
        onCancel={() => setExportOpen(false)}
      >
        <p>
          Included data classes: <strong className="text-ink">public registry fields</strong>
          {exportScores ? (
            <>
              {" "}
              + <strong className="text-flag-warn">scores & thesis fit (confidential)</strong>
            </>
          ) : null}
          . Notes, valuations, outreach history, dossiers and officer birth data are never exported.
          The export is audit-logged and the file carries an attributable export id.
        </p>
        <label className="mt-3 flex cursor-pointer items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="size-3.5 accent-[var(--accent)]"
            checked={exportScores}
            onChange={(e) => setExportScores(e.target.checked)}
          />
          Include scores & thesis fit (confidential — logged)
        </label>
      </ConfirmDialog>
    </div>
  );
}
