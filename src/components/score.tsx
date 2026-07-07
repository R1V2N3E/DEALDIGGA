"use client";

import type { ReactNode } from "react";
import { AlertTriangle, OctagonX, TrendingDown } from "lucide-react";
import type { DimensionId, FactorEvidence, ScoreFlag, ScoreStatus, Tier } from "@/lib/types";
import { formatNumber } from "@/lib/format";
import { SourceTag } from "./source-tag";
import { cn } from "./ui";

/**
 * Canonical score components per ux-design-charter §5: ScoreBadge,
 * ConfidenceIndicator, FlagChip, EvidencePopover, dimension micro-bars.
 * Tier ramp §4.4 — A ≥75 emerald, B 60–74 teal, C 45–59 sky, D <45 zinc;
 * the warm band is reserved for engine-detected risk.
 */

export function tierOf(score: number): Tier {
  return score >= 75 ? "A" : score >= 60 ? "B" : score >= 45 ? "C" : "D";
}

const TIER_TEXT: Record<Tier, string> = {
  A: "text-tier-a",
  B: "text-tier-b",
  C: "text-tier-c",
  D: "text-tier-d",
};

const TIER_CHIP: Record<Tier, string> = {
  A: "border-tier-a/30 bg-tier-a/10 text-tier-a",
  B: "border-tier-b/30 bg-tier-b/10 text-tier-b",
  C: "border-tier-c/30 bg-tier-c/10 text-tier-c",
  D: "border-edge2 bg-panel2 text-tier-d",
};

export function scoreColor(score: number): string {
  return TIER_TEXT[tierOf(score)];
}

export function scoreStroke(score: number): string {
  const tier = tierOf(score);
  return tier === "A" ? "var(--tier-a)" : tier === "B" ? "var(--tier-b)" : tier === "C" ? "var(--tier-c)" : "var(--tier-d)";
}

// ------------------------------------------------------------- ScoreBadge

/**
 * DealScore + tier chip (§5). `dc` renders the mandatory ConfidenceIndicator
 * companion; a missing score renders an em dash, never 0.
 */
export function ScoreBadge({
  score,
  tier,
  dc,
  size = "sm",
  title,
}: {
  score: number | null | undefined;
  tier?: Tier | null;
  dc?: number | null;
  size?: "sm" | "md" | "lg";
  title?: string;
}) {
  if (score === null || score === undefined) {
    return <span className="text-xs text-ink-faint">—</span>;
  }
  const t = tier ?? tierOf(score);
  const sizeCls =
    size === "lg" ? "px-2.5 py-1 text-base" : size === "md" ? "px-2 py-0.5 text-sm" : "px-1.5 py-0.5 text-xs";
  return (
    <span className="inline-flex items-center gap-1.5" title={title}>
      <span
        className={cn(
          "tnum inline-flex min-w-9 items-center justify-center gap-1 rounded-md border font-semibold",
          sizeCls,
          TIER_CHIP[t],
        )}
      >
        {Math.round(score)}
        <span className="font-medium opacity-80">{t}</span>
      </span>
      {dc !== undefined && dc !== null ? <ConfidenceIndicator dc={dc} /> : null}
    </span>
  );
}

// ---------------------------------------------------- ConfidenceIndicator

/** DC levels per §4.4: ≥0.75, 0.50–0.74, 0.35–0.49, <0.35 (= in enrichment). */
function dcLevel(dc: number): { label: string; filled: number } {
  if (dc >= 0.75) return { label: "High confidence", filled: 4 };
  if (dc >= 0.5) return { label: "Medium confidence", filled: 3 };
  if (dc >= 0.35) return { label: "Low confidence", filled: 2 };
  return { label: "Insufficient — in enrichment", filled: 1 };
}

/** DC at a glance: 4-step bars, exact value on hover (mandatory beside scores). */
export function ConfidenceIndicator({ dc, showValue }: { dc: number; showValue?: boolean }) {
  const { label, filled } = dcLevel(dc);
  return (
    <span
      className="inline-flex items-end gap-px align-middle"
      title={`DataConfidence ${dc.toFixed(2)} — ${label}`}
      aria-label={`DataConfidence ${dc.toFixed(2)} — ${label}`}
    >
      {[3, 5, 7, 9].map((h, i) => (
        <span
          key={h}
          className={cn("w-[3px] rounded-[1px]", i < filled ? "bg-accent" : "bg-edge2")}
          style={{ height: h }}
        />
      ))}
      {showValue ? <span className="tnum ml-1 text-[11px] text-ink-dim">{dc.toFixed(2)}</span> : null}
    </span>
  );
}

// ---------------------------------------------------------------- status

export const STATUS_LABELS: Record<ScoreStatus, string> = {
  ranked: "Ranked",
  screened_out: "Out of scope",
  disqualified: "Disqualified",
  stand_out_fail: "Parked — stand-out screen",
  enrich: "In enrichment",
};

/** Compact single-line labels for the badge; the full phrasing lives in
 * STATUS_LABELS (filter rail, data-health) and the hover title. */
const STATUS_BADGE_LABELS: Partial<Record<ScoreStatus, string>> = {
  stand_out_fail: "Parked",
};

/** Non-ranked lifecycle marker. Neutral tones; warm colors stay with flags. */
export function StatusBadge({ status, reason }: { status: ScoreStatus; reason?: string | null }) {
  if (status === "ranked") return null;
  const label = STATUS_BADGE_LABELS[status] ?? STATUS_LABELS[status] ?? status;
  return (
    <span
      title={reason ?? STATUS_LABELS[status] ?? undefined}
      className={cn(
        "inline-flex max-w-full items-center truncate whitespace-nowrap rounded-full border px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide",
        status === "disqualified"
          ? "border-flag-gate/30 bg-flag-gate/10 text-flag-gate"
          : "border-edge2 bg-panel2 text-ink-dim",
      )}
    >
      {/* Unknown future statuses render their raw id instead of breaking. */}
      {label}
    </span>
  );
}

// ---------------------------------------------------------------- FlagChip

const FLAG_STYLE: Record<ScoreFlag["severity"], { cls: string; icon: ReactNode }> = {
  gate: { cls: "border-flag-gate/30 bg-flag-gate/10 text-flag-gate", icon: <OctagonX size={11} aria-hidden /> },
  cap: { cls: "border-flag-cap/30 bg-flag-cap/10 text-flag-cap", icon: <TrendingDown size={11} aria-hidden /> },
  warn: { cls: "border-flag-warn/30 bg-flag-warn/10 text-flag-warn", icon: <AlertTriangle size={11} aria-hidden /> },
};

/** Gate/cap/warning chip (§5): severity color + icon + label, detail on hover. */
export function FlagChip({ flag, compact }: { flag: ScoreFlag; compact?: boolean }) {
  // Unknown future severities degrade to the mildest risk style, never crash.
  const s = FLAG_STYLE[flag.severity] ?? FLAG_STYLE.warn;
  return (
    <span
      title={`${flag.label} — ${flag.detail}`}
      className={cn(
        "inline-flex max-w-44 items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium",
        s.cls,
      )}
    >
      {s.icon}
      <span className="truncate">{compact ? flag.id : flag.label}</span>
    </span>
  );
}

/** Highest-severity-first flag row, max N chips + overflow count (§3 S2). */
export function FlagChips({ flags, max = 2 }: { flags: ScoreFlag[]; max?: number }) {
  if (flags.length === 0) return null;
  const shown = flags.slice(0, max);
  const rest = flags.length - shown.length;
  return (
    <span className="inline-flex max-w-full flex-nowrap items-center gap-1 overflow-hidden">
      {shown.map((f, i) => (
        <FlagChip key={`${f.id}-${i}`} flag={f} compact />
      ))}
      {rest > 0 ? <span className="shrink-0 text-[10px] text-ink-faint">+{rest}</span> : null}
    </span>
  );
}

// ---------------------------------------------------------- dimension bars

export interface DimBar {
  id: DimensionId;
  score: number | null;
  /** Dimension confidence; < 0.5 renders the bar hatched (§3 S2). */
  confidence: number | null;
}

const DIM_SHORT: Record<DimensionId, string> = { aq: "AQ", cp: "CP", so: "SO" };

/**
 * Three stacked AQ/CP/SO micro-bars, fixed order. Each bar is tier-colored by
 * its own score; low confidence (DC < 0.5) dims the fill rather than hatching
 * it — most registry-only rows sit below 0.5, so a busy hatch read as noise.
 */
export function DimensionBars({ dims }: { dims: DimBar[] }) {
  const order: DimensionId[] = ["aq", "cp", "so"];
  return (
    <span
      className="inline-flex w-full max-w-[104px] flex-col justify-center gap-[3px]"
      aria-label="AQ / CP / SO dimension scores"
    >
      {order.map((id) => {
        const d = dims.find((x) => x.id === id);
        const score = d?.score ?? null;
        const lowConf = (d?.confidence ?? 1) < 0.5;
        return (
          <span
            key={id}
            className="flex items-center gap-1.5"
            title={`${DIM_SHORT[id]} ${score !== null ? Math.round(score) : "no data"}${
              d?.confidence != null ? ` · confidence ${d.confidence.toFixed(2)}` : ""
            }`}
          >
            <span className="w-4 shrink-0 text-[9px] font-semibold uppercase leading-none text-ink-faint">
              {DIM_SHORT[id]}
            </span>
            <span className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-edge2/60">
              {score !== null ? (
                <span
                  className={cn("block h-full rounded-full transition-[width]", lowConf && "opacity-45")}
                  style={{
                    width: `${Math.min(100, Math.max(2, score))}%`,
                    background: scoreStroke(score),
                  }}
                />
              ) : null}
            </span>
          </span>
        );
      })}
    </span>
  );
}

// ------------------------------------------------------------- ScoreRing

export function ScoreRing({ score, size = 44, label }: { score: number; size?: number; label?: string }) {
  const r = (size - 8) / 2;
  const c = 2 * Math.PI * r;
  const filled = (score / 100) * c;
  return (
    <div className="flex flex-col items-center gap-1" title={label ? `${label}: ${score}/100` : `${score}/100`}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--surface-2)" strokeWidth="4" />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={scoreStroke(score)}
          strokeWidth="4"
          strokeLinecap="round"
          strokeDasharray={`${filled} ${c - filled}`}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
        <text
          x="50%"
          y="52%"
          dominantBaseline="middle"
          textAnchor="middle"
          className="tnum"
          fill="currentColor"
          fontSize={size * 0.3}
          fontWeight={600}
        >
          {Math.round(score)}
        </text>
      </svg>
      {label ? <span className="text-[10px] uppercase tracking-wider text-ink-faint">{label}</span> : null}
    </div>
  );
}

export function MiniBar({ value, className, hatched }: { value: number; className?: string; hatched?: boolean }) {
  return (
    <div className={cn("h-1.5 w-full overflow-hidden rounded-full bg-panel2", className)}>
      <div
        className="h-full rounded-full"
        style={{
          width: `${Math.min(100, Math.max(0, value))}%`,
          background: hatched
            ? `repeating-linear-gradient(45deg, ${scoreStroke(value)}, ${scoreStroke(value)} 3px, transparent 3px, transparent 6px)`
            : scoreStroke(value),
        }}
      />
    </div>
  );
}

// -------------------------------------------------------- EvidencePopover

/** Generic value rendering for §7.5 factor inputs — unknown shapes never break. */
function inputValueText(v: unknown): string {
  if (v === null || v === undefined) return "—";
  if (typeof v === "number") return formatNumber(v);
  if (Array.isArray(v)) return v.map((x) => inputValueText(x)).join(", ");
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

/**
 * The only evidence renderer (§5): value, score, weight, effective weight,
 * contribution, confidence, reason, raw inputs, flags and per-source
 * provenance (as SourceTags) for one factor (framework §7.5).
 * Details/summary keeps it lazy and dependency-free.
 */
export function EvidencePopover({
  factor,
  flags,
  children,
}: {
  factor: FactorEvidence;
  flags: ScoreFlag[];
  children: ReactNode;
}) {
  const raised = flags.filter((f) => factor.flags.includes(f.id) && f.signalId === factor.signalId);
  const inputEntries = Object.entries(factor.inputs ?? {});
  return (
    <details data-popover className="group relative">
      <summary className="cursor-pointer list-none rounded-sm outline-offset-2 focus-visible:outline focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
        {children}
      </summary>
      <div className="anim-fade-up absolute left-0 top-full z-30 mt-1 w-80 rounded-lg border border-edge2 bg-panel2 p-3 shadow-pop">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="text-xs font-semibold text-ink">{factor.label}</div>
            <div className="mt-0.5 font-mono text-[10px] text-ink-faint">{factor.signalId}</div>
          </div>
          <span className={cn("tnum text-sm font-bold", scoreColor(factor.score))}>
            {Math.round(factor.score)}
          </span>
        </div>

        {factor.value !== undefined ? (
          <div className="tnum mt-2 text-[11px] text-ink-dim">
            Value:{" "}
            <span className="text-ink">
              {typeof factor.value === "number" ? formatNumber(factor.value) : String(factor.value)}
            </span>
            {factor.estimated ? (
              <span className="ml-1 text-ink-faint">
                est.
                {factor.interval
                  ? ` [${formatNumber(Math.round(factor.interval[0]))}–${formatNumber(Math.round(factor.interval[1]))}]`
                  : ""}
              </span>
            ) : null}
          </div>
        ) : null}
        {factor.estimationMethod ? (
          <div className="mt-0.5 text-[11px] text-ink-faint">Method: {factor.estimationMethod}</div>
        ) : null}

        <p className="mt-2 text-[11px] leading-relaxed text-ink-dim">{factor.reason}</p>

        <div className="tnum mt-2 grid grid-cols-2 gap-x-3 gap-y-0.5 text-[11px] text-ink-faint">
          <span>
            Weight <span className="text-ink-dim">{(factor.weight * 100).toFixed(0)}%</span>
          </span>
          <span>
            Effective <span className="text-ink-dim">{(factor.effectiveWeight * 100).toFixed(0)}%</span>
          </span>
          <span>
            Contribution <span className="text-ink-dim">{factor.contribution.toFixed(1)} pts</span>
          </span>
          <span>
            Confidence <span className="text-ink-dim">{factor.confidence.toFixed(2)}</span>
          </span>
        </div>

        {inputEntries.length > 0 ? (
          <dl className="mt-2 flex flex-col gap-0.5 border-t border-edge pt-2 text-[11px]">
            {inputEntries.map(([k, v]) => (
              <div key={k} className="flex items-baseline justify-between gap-2">
                <dt className="shrink-0 font-mono text-[10px] text-ink-faint">{k}</dt>
                <dd className="tnum min-w-0 truncate text-right text-ink-dim" title={inputValueText(v)}>
                  {inputValueText(v)}
                </dd>
              </div>
            ))}
          </dl>
        ) : null}

        {raised.length > 0 ? (
          <div className="mt-2 flex flex-wrap gap-1">
            {raised.map((f, i) => (
              <FlagChip key={`${f.id}-${i}`} flag={f} />
            ))}
          </div>
        ) : null}

        {factor.provenance.length > 0 ? (
          <div className="mt-2 flex flex-wrap gap-1.5 border-t border-edge pt-2">
            {factor.provenance.map((p, i) => (
              <SourceTag
                key={i}
                source={p.source}
                fetchedAt={p.fetchedAt}
                refValue={p.ref}
                method={p.method}
              />
            ))}
          </div>
        ) : null}
      </div>
    </details>
  );
}
