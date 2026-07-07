"use client";

import {
  useEffect,
  useMemo,
  useRef,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronDown, ChevronRight, ChevronUp } from "lucide-react";
import { cn } from "./ui";

/**
 * DataTable — the list primitive per ux charter §5: sticky header,
 * virtualized rows (S9), fixed row heights (S2), sortable headers (S4),
 * roving focus with `j/k/x/e/Enter/Esc` (§1.1), bulk selection with
 * shift-range (S8) and inline row expansion (S10). Structural expand +
 * select columns are owned here; data columns come from the caller.
 */

export interface DataTableColumn<Row> {
  id: string;
  label: string;
  /** Expanded name for abbreviated headers (U8: expansion on hover). */
  title?: string;
  width: number;
  numeric?: boolean;
  /** Present = header sorts by this id. */
  sortId?: string;
  cell: (row: Row) => ReactNode;
}

export interface DataTableSort {
  id: string;
  dir: "asc" | "desc";
}

interface DataTableProps<Row> {
  columns: DataTableColumn<Row>[];
  rowCount: number;
  /** Sparse accessor: undefined = not yet loaded → SkeletonRow. */
  getRow: (index: number) => Row | undefined;
  rowKey: (row: Row) => number;
  rowHeight: number;
  expandedHeight: number;
  sort: DataTableSort;
  onSortClick: (sortId: string) => void;
  selected: ReadonlySet<number>;
  onRowCheckbox: (index: number, shiftKey: boolean) => void;
  onToggleSelectAll: () => void;
  allLoadedSelected: boolean;
  focusIndex: number;
  onFocusIndex: (index: number) => void;
  expandedKeys: ReadonlySet<number>;
  onToggleExpand: (key: number) => void;
  renderExpanded: (row: Row) => ReactNode;
  onOpenRow: (row: Row) => void;
  onEscape: () => void;
  onAddShortcut?: () => void;
  /** Report the visible index window so the caller can page-fetch (S9). */
  onVisibleRange: (start: number, end: number) => void;
  emptyState: ReactNode;
  /** True during the very first fetch: renders a full skeleton body. */
  loadingInitial?: boolean;
  ariaLabel: string;
}

const STRUCT_EXPAND_W = 28;
const STRUCT_SELECT_W = 32;
/** Sticky offsets: expand 0, select 28, first data column (company) 60. */
const STICKY_COMPANY_LEFT = STRUCT_EXPAND_W + STRUCT_SELECT_W;

export function DataTable<Row>({
  columns,
  rowCount,
  getRow,
  rowKey,
  rowHeight,
  expandedHeight,
  sort,
  onSortClick,
  selected,
  onRowCheckbox,
  onToggleSelectAll,
  allLoadedSelected,
  focusIndex,
  onFocusIndex,
  expandedKeys,
  onToggleExpand,
  renderExpanded,
  onOpenRow,
  onEscape,
  onAddShortcut,
  onVisibleRange,
  emptyState,
  loadingInitial,
  ariaLabel,
}: DataTableProps<Row>) {
  const scrollRef = useRef<HTMLDivElement>(null);

  const gridTemplate = useMemo(
    () =>
      [
        `${STRUCT_EXPAND_W}px`,
        `${STRUCT_SELECT_W}px`,
        ...columns.map((c, i) => (i === 0 ? `minmax(${c.width}px, 1fr)` : `${c.width}px`)),
      ].join(" "),
    [columns],
  );

  const virtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => {
      const row = getRow(index);
      const expanded = row !== undefined && expandedKeys.has(rowKey(row));
      return rowHeight + (expanded ? expandedHeight : 0);
    },
    overscan: 10,
    // SSR: without a scroll element the virtualizer would render zero rows;
    // assume one viewport so the first page is server-rendered (S6).
    initialRect: { width: 1280, height: 800 },
  });

  // Row heights change with density or expansion — remeasure, never shift.
  useEffect(() => {
    virtualizer.measure();
  }, [virtualizer, rowHeight, expandedKeys]);

  const virtualItems = virtualizer.getVirtualItems();
  const rangeStart = virtualItems[0]?.index ?? 0;
  const rangeEnd = virtualItems[virtualItems.length - 1]?.index ?? 0;
  useEffect(() => {
    if (rowCount > 0) onVisibleRange(rangeStart, rangeEnd);
  }, [rangeStart, rangeEnd, rowCount, onVisibleRange]);

  useEffect(() => {
    if (focusIndex >= 0 && focusIndex < rowCount) {
      virtualizer.scrollToIndex(focusIndex, { align: "auto" });
    }
  }, [focusIndex, rowCount, virtualizer]);

  function moveFocus(delta: number) {
    if (rowCount === 0) return;
    const next = Math.min(rowCount - 1, Math.max(0, (focusIndex < 0 ? -1 : focusIndex) + delta));
    onFocusIndex(next);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    // Modifier combos belong to the global keymap (e.g. Cmd/Ctrl+K palette).
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const target = e.target as HTMLElement;
    if (target.closest("input, textarea, select, [contenteditable]") && e.key !== "Escape") return;
    const focusedRow = focusIndex >= 0 ? getRow(focusIndex) : undefined;
    switch (e.key) {
      case "j":
      case "ArrowDown":
        e.preventDefault();
        moveFocus(1);
        break;
      case "k":
      case "ArrowUp":
        e.preventDefault();
        moveFocus(-1);
        break;
      case "PageDown":
        e.preventDefault();
        moveFocus(10);
        break;
      case "PageUp":
        e.preventDefault();
        moveFocus(-10);
        break;
      case "Home":
        e.preventDefault();
        onFocusIndex(0);
        break;
      case "End":
        e.preventDefault();
        onFocusIndex(rowCount - 1);
        break;
      case "Enter":
        if (focusedRow) {
          e.preventDefault();
          onOpenRow(focusedRow);
        }
        break;
      case "x":
      case " ":
        if (focusIndex >= 0) {
          e.preventDefault();
          onRowCheckbox(focusIndex, e.shiftKey);
        }
        break;
      case "e":
        if (focusedRow) {
          e.preventDefault();
          onToggleExpand(rowKey(focusedRow));
        }
        break;
      case "a":
        if (onAddShortcut) {
          e.preventDefault();
          onAddShortcut();
        }
        break;
      case "Escape":
        onEscape();
        break;
    }
  }

  const showEmpty = !loadingInitial && rowCount === 0;
  const skeletonCount = Math.max(8, Math.min(14, rowCount || 12));

  return (
    <div
      ref={scrollRef}
      role="grid"
      aria-label={ariaLabel}
      aria-rowcount={rowCount}
      aria-activedescendant={focusIndex >= 0 ? `dt-row-${focusIndex}` : undefined}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      className="dt-scroll relative h-full overflow-auto overscroll-contain rounded-xl border border-edge bg-panel outline-none focus-visible:border-accent/60"
    >
      {/* Sticky header (S1) */}
      <div
        role="row"
        aria-rowindex={1}
        className="dt-header sticky top-0 z-30 min-w-max border-b border-edge bg-panel2"
        style={{ display: "grid", gridTemplateColumns: gridTemplate }}
      >
        <div role="columnheader" aria-label="Expand" className="dt-sticky sticky left-0 z-10 bg-panel2" />
        <div
          role="columnheader"
          aria-label="Select"
          className="dt-sticky sticky z-10 flex items-center justify-center bg-panel2"
          style={{ left: STRUCT_EXPAND_W }}
        >
          <input
            type="checkbox"
            aria-label="Select all loaded rows"
            className="size-3.5 accent-[var(--accent)]"
            checked={allLoadedSelected && rowCount > 0}
            onChange={onToggleSelectAll}
          />
        </div>
        {columns.map((col, i) => {
          const active = col.sortId !== undefined && sort.id === col.sortId;
          const sortable = col.sortId !== undefined;
          return (
            <div
              key={col.id}
              role="columnheader"
              aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
              className={cn(
                "flex h-9 items-center bg-panel2",
                i === 0 && "dt-sticky sticky z-10",
                col.numeric ? "justify-end pr-3" : "pl-3",
              )}
              style={i === 0 ? { left: STICKY_COMPANY_LEFT } : undefined}
            >
              {sortable ? (
                <button
                  type="button"
                  title={col.title ?? `Sort by ${col.label}`}
                  onClick={() => onSortClick(col.sortId as string)}
                  className={cn(
                    "inline-flex max-w-full cursor-pointer items-center gap-1 truncate rounded-sm text-[11px] font-medium uppercase tracking-wider outline-offset-2 focus-visible:outline focus-visible:outline-accent",
                    active ? "text-ink" : "text-ink-faint hover:text-ink-dim",
                  )}
                >
                  <span className="truncate">{col.label}</span>
                  {active ? (
                    sort.dir === "asc" ? (
                      <ChevronUp size={12} aria-hidden className="shrink-0" />
                    ) : (
                      <ChevronDown size={12} aria-hidden className="shrink-0" />
                    )
                  ) : null}
                </button>
              ) : (
                <span title={col.title} className="truncate text-[11px] font-medium uppercase tracking-wider text-ink-faint">
                  {col.label}
                </span>
              )}
            </div>
          );
        })}
      </div>

      {showEmpty ? (
        <div className="p-6">{emptyState}</div>
      ) : loadingInitial ? (
        <div className="min-w-max">
          {Array.from({ length: skeletonCount }, (_, i) => (
            <SkeletonRow key={i} gridTemplate={gridTemplate} height={rowHeight} columns={columns.length} />
          ))}
        </div>
      ) : (
        <div className="relative min-w-max" style={{ height: virtualizer.getTotalSize() }}>
          {virtualItems.map((vi) => {
            const row = getRow(vi.index);
            if (row === undefined) {
              return (
                <div
                  key={`s-${vi.index}`}
                  className="absolute left-0 top-0 w-full min-w-max"
                  style={{ transform: `translateY(${vi.start}px)`, height: vi.size }}
                >
                  <SkeletonRow gridTemplate={gridTemplate} height={rowHeight} columns={columns.length} />
                </div>
              );
            }
            const key = rowKey(row);
            const isSelected = selected.has(key);
            const isExpanded = expandedKeys.has(key);
            const isFocused = focusIndex === vi.index;
            return (
              <div
                key={key}
                id={`dt-row-${vi.index}`}
                role="row"
                aria-rowindex={vi.index + 2}
                aria-selected={isSelected}
                data-selected={isSelected || undefined}
                data-focused={isFocused || undefined}
                className="dt-row absolute left-0 top-0 w-full min-w-max"
                style={{ transform: `translateY(${vi.start}px)`, height: vi.size }}
              >
                <div
                  className="dt-rowline group cursor-pointer border-b border-edge"
                  style={{ display: "grid", gridTemplateColumns: gridTemplate, height: rowHeight }}
                  onClick={() => {
                    onFocusIndex(vi.index);
                    onOpenRow(row);
                  }}
                >
                  <div role="gridcell" className="dt-sticky sticky left-0 z-10 flex items-center justify-center">
                    <button
                      type="button"
                      aria-label={isExpanded ? "Collapse score breakdown" : "Expand score breakdown"}
                      aria-expanded={isExpanded}
                      title="Score breakdown (e)"
                      className="cursor-pointer rounded-sm p-0.5 text-ink-faint outline-offset-1 hover:text-ink focus-visible:outline focus-visible:outline-accent"
                      onClick={(e) => {
                        e.stopPropagation();
                        onFocusIndex(vi.index);
                        onToggleExpand(key);
                      }}
                    >
                      {isExpanded ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
                    </button>
                  </div>
                  <div
                    role="gridcell"
                    className="dt-sticky sticky z-10 flex items-center justify-center"
                    style={{ left: STRUCT_EXPAND_W }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <input
                      type="checkbox"
                      aria-label="Select row"
                      className="size-3.5 accent-[var(--accent)]"
                      checked={isSelected}
                      onClick={(e) => {
                        // Native checkbox click carries the shift modifier for
                        // range selection (S8); onChange loses it in React.
                        e.stopPropagation();
                        onRowCheckbox(vi.index, e.shiftKey);
                      }}
                      onChange={() => {}}
                    />
                  </div>
                  {columns.map((col, i) => (
                    <div
                      key={col.id}
                      role="gridcell"
                      className={cn(
                        "flex min-w-0 items-center",
                        i === 0 && "dt-sticky sticky z-10",
                        col.numeric ? "justify-end pr-3" : "pl-3 pr-2",
                      )}
                      style={i === 0 ? { left: STICKY_COMPANY_LEFT } : undefined}
                    >
                      {col.cell(row)}
                    </div>
                  ))}
                </div>
                {isExpanded ? (
                  <div
                    className="overflow-y-auto border-b border-edge bg-panel2/40 px-4 py-3"
                    style={{ height: expandedHeight }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    {renderExpanded(row)}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * SkeletonRow (ux charter §5): dimensionally identical to the loaded row it
 * replaces — same height and grid — so data arrival shifts nothing (§6.3).
 */
export function SkeletonRow({
  gridTemplate,
  height,
  columns,
}: {
  gridTemplate: string;
  height: number;
  columns: number;
}) {
  return (
    <div
      aria-hidden
      className="border-b border-edge"
      style={{ display: "grid", gridTemplateColumns: gridTemplate, height }}
    >
      <div />
      <div className="flex items-center justify-center">
        <span className="size-3.5 animate-pulse rounded-sm bg-panel2" />
      </div>
      {Array.from({ length: columns }, (_, i) => (
        <div key={i} className="flex items-center px-3">
          <span
            className="h-3 animate-pulse rounded-sm bg-panel2"
            style={{ width: `${i === 0 ? 70 : 55 - ((i * 7) % 25)}%` }}
          />
        </div>
      ))}
    </div>
  );
}
