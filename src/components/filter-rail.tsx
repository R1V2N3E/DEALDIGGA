"use client";

import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, X } from "lucide-react";
import { cn } from "./ui";

/**
 * FilterRail per ux charter §5 + §3 S5: faceted filter groups with live
 * result counts per option (computed server-side against the other active
 * facets), collapsible groups, and removable active-filter chips. Purely
 * presentational — state lives in the screener's URL (S6).
 */

export function FilterRail({
  children,
  onClearAll,
  activeCount,
}: {
  children: ReactNode;
  onClearAll: () => void;
  activeCount: number;
}) {
  return (
    <div className="flex h-full flex-col overflow-hidden rounded-xl border border-edge bg-panel">
      <div className="flex items-center justify-between border-b border-edge px-3 py-2">
        <span className="text-[11px] font-medium uppercase tracking-wider text-ink-faint">Filters</span>
        {activeCount > 0 ? (
          <button
            type="button"
            onClick={onClearAll}
            className="cursor-pointer rounded-sm text-[11px] text-accent outline-offset-2 hover:underline focus-visible:outline focus-visible:outline-accent"
          >
            Clear all ({activeCount})
          </button>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1 py-1">{children}</div>
    </div>
  );
}

export interface FacetOptionView {
  value: string;
  label: string;
  count?: number;
  /** Render the value in mono (country codes, registry terms). */
  mono?: boolean;
  icon?: ReactNode;
}

export function FacetGroup({
  label,
  options,
  selected,
  onToggle,
  defaultOpen = true,
  maxVisible = 8,
}: {
  label: string;
  options: FacetOptionView[];
  selected: string[];
  onToggle: (value: string) => void;
  defaultOpen?: boolean;
  maxVisible?: number;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [showAll, setShowAll] = useState(false);
  // Selected options always stay visible, even beyond the cap (U4).
  const visible = showAll
    ? options
    : options.filter((o, i) => i < maxVisible || selected.includes(o.value));
  const hidden = options.length - visible.length;
  return (
    <section className="border-b border-edge/60 py-1 last:border-b-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full cursor-pointer items-center gap-1 rounded-sm px-2 py-1.5 text-left text-[11px] font-medium uppercase tracking-wider text-ink-dim outline-offset-1 hover:text-ink focus-visible:outline focus-visible:outline-accent"
      >
        {open ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden />}
        {label}
        {selected.length > 0 ? (
          <span className="tnum ml-auto rounded-full bg-accent/15 px-1.5 text-[10px] font-semibold normal-case text-accent">
            {selected.length}
          </span>
        ) : null}
      </button>
      {open ? (
        <div className="flex flex-col pb-1">
          {options.length === 0 ? (
            <span className="px-2 py-1 text-[11px] text-ink-faint">No options in current results</span>
          ) : (
            visible.map((o) => {
              const checked = selected.includes(o.value);
              const zero = (o.count ?? 0) === 0 && !checked;
              return (
                <label
                  key={o.value}
                  className={cn(
                    "flex cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-sm hover:bg-panel2",
                    zero ? "text-ink-faint" : "text-ink-dim",
                  )}
                >
                  <input
                    type="checkbox"
                    className="size-3.5 shrink-0 accent-[var(--accent)]"
                    checked={checked}
                    onChange={() => onToggle(o.value)}
                  />
                  {o.icon}
                  <span className={cn("min-w-0 flex-1 truncate", o.mono && "font-mono text-xs uppercase")} title={o.label}>
                    {o.label}
                  </span>
                  <span className="tnum shrink-0 text-[11px] text-ink-faint">{o.count ?? "—"}</span>
                </label>
              );
            })
          )}
          {hidden > 0 && !showAll ? (
            <button
              type="button"
              onClick={() => setShowAll(true)}
              className="cursor-pointer rounded-sm px-2 py-1 text-left text-[11px] text-accent outline-offset-1 hover:underline focus-visible:outline focus-visible:outline-accent"
            >
              Show all ({options.length})
            </button>
          ) : null}
          {showAll && options.length > maxVisible ? (
            <button
              type="button"
              onClick={() => setShowAll(false)}
              className="cursor-pointer rounded-sm px-2 py-1 text-left text-[11px] text-accent outline-offset-1 hover:underline focus-visible:outline focus-visible:outline-accent"
            >
              Show fewer
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

/** Min/max range facet (DealScore, DataConfidence). Commits on blur/Enter. */
export function RangeGroup({
  label,
  min,
  max,
  placeholderMin,
  placeholderMax,
  step,
  onCommit,
}: {
  label: string;
  min: number | undefined;
  max: number | undefined;
  placeholderMin: string;
  placeholderMax: string;
  step: number;
  onCommit: (min: number | undefined, max: number | undefined) => void;
}) {
  const [open, setOpen] = useState(true);
  const [lo, setLo] = useState(min?.toString() ?? "");
  const [hi, setHi] = useState(max?.toString() ?? "");
  // Resync local drafts when the URL state changes externally (back/forward).
  const [prev, setPrev] = useState({ min, max });
  if (prev.min !== min || prev.max !== max) {
    setPrev({ min, max });
    setLo(min?.toString() ?? "");
    setHi(max?.toString() ?? "");
  }
  const commit = () => {
    const parse = (v: string) => (v.trim() === "" ? undefined : Number(v));
    const nlo = parse(lo);
    const nhi = parse(hi);
    onCommit(
      nlo !== undefined && Number.isFinite(nlo) ? nlo : undefined,
      nhi !== undefined && Number.isFinite(nhi) ? nhi : undefined,
    );
  };
  const inputCls =
    "tnum w-full min-w-0 rounded-sm border border-edge2 bg-panel2/60 px-1.5 py-1 text-xs text-ink placeholder:text-ink-faint focus:border-accent/50 focus:outline-none";
  const active = min !== undefined || max !== undefined;
  return (
    <section className="border-b border-edge/60 py-1 last:border-b-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full cursor-pointer items-center gap-1 rounded-sm px-2 py-1.5 text-left text-[11px] font-medium uppercase tracking-wider text-ink-dim outline-offset-1 hover:text-ink focus-visible:outline focus-visible:outline-accent"
      >
        {open ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden />}
        {label}
        {active ? <span className="ml-auto size-1.5 rounded-full bg-accent" /> : null}
      </button>
      {open ? (
        <div className="flex items-center gap-1.5 px-2 pb-2">
          <input
            aria-label={`${label} minimum`}
            inputMode="decimal"
            step={step}
            placeholder={placeholderMin}
            value={lo}
            onChange={(e) => setLo(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => e.key === "Enter" && commit()}
            className={inputCls}
          />
          <span className="text-xs text-ink-faint">–</span>
          <input
            aria-label={`${label} maximum`}
            inputMode="decimal"
            step={step}
            placeholder={placeholderMax}
            value={hi}
            onChange={(e) => setHi(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => e.key === "Enter" && commit()}
            className={inputCls}
          />
        </div>
      ) : null}
    </section>
  );
}

export interface FilterChip {
  key: string;
  label: string;
  onRemove: () => void;
}

/** Active filters as removable chips above the table (S5); they stay
 * visible on zero-result states so dead ends have a one-click exit (U4). */
export function ActiveFilterChips({ chips }: { chips: FilterChip[] }) {
  if (chips.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {chips.map((c) => (
        <span
          key={c.key}
          className="inline-flex items-center gap-1 rounded-full border border-accent/30 bg-accent/10 py-0.5 pl-2 pr-1 text-[11px] font-medium text-accent"
        >
          {c.label}
          <button
            type="button"
            aria-label={`Remove filter ${c.label}`}
            onClick={c.onRemove}
            className="cursor-pointer rounded-full p-0.5 outline-offset-1 hover:bg-accent/15 focus-visible:outline focus-visible:outline-accent"
          >
            <X size={11} aria-hidden />
          </button>
        </span>
      ))}
    </div>
  );
}
