"use client";

import type { ReactNode } from "react";
import { Eye, KanbanSquare } from "lucide-react";
import type { DataTableColumn } from "@/components/data-table";
import {
  ConfidenceIndicator,
  DimensionBars,
  EvidencePopover,
  FlagChips,
  ScoreBadge,
  StatusBadge,
  scoreColor,
} from "@/components/score";
import { cn } from "@/components/ui";
import { AskAiButton } from "@/components/assistant/ask-ai";
import { assistantPrompts } from "@/lib/assistant";
import {
  ageBracket,
  formatApproxEur,
  formatMoneyRange,
  formatPercent,
  timeAgo,
  yearsSince,
} from "@/lib/format";
import type {
  Density,
  ScreenerColumnMeta,
  ScreenerFactor,
  ScreenerRow,
} from "@/lib/screener-params";

/**
 * Column-set cell renderers (ux charter §3 S2–S3). Every score-derived
 * datum opens its §7.5 evidence through the canonical EvidencePopover
 * (U3); values backed by confidence < 0.5 render muted with a dashed
 * underline, never hidden (§4.4); missing values are an em dash (§4.5).
 */

function Dash() {
  return <span className="text-xs text-ink-faint">—</span>;
}

function factorOf(row: ScreenerRow, signalId: string): ScreenerFactor | undefined {
  return row.score?.factors.find((f) => f.signalId === signalId);
}

const lowConfCls = "underline decoration-dashed decoration-ink-faint underline-offset-2";

function FactorCell({
  row,
  signalId,
  display,
  numeric,
}: {
  row: ScreenerRow;
  signalId: string;
  display?: (f: ScreenerFactor) => ReactNode;
  numeric?: boolean;
}) {
  const f = factorOf(row, signalId);
  if (!f) return <Dash />;
  const content = display ? display(f) : (f.value ?? Math.round(f.score));
  return (
    <EvidencePopover factor={f} flags={row.score?.flags ?? []}>
      <span
        className={cn(
          "block max-w-full truncate text-xs text-ink-dim",
          numeric && "tnum",
          f.confidence < 0.5 && lowConfCls,
        )}
        title={typeof f.value === "string" ? f.value : undefined}
      >
        {content}
        {f.estimated ? <span className="text-ink-faint"> est.</span> : null}
      </span>
    </EvidencePopover>
  );
}

/** Filed EUR-approx money or the benchmark-estimate range (`est.`, §4.5). */
function MoneyCell({
  filed,
  currency,
  estimateRange,
  estimateBasis,
}: {
  filed: number | null | undefined;
  currency: string | undefined;
  estimateRange?: [number, number];
  estimateBasis?: string;
}) {
  if (filed !== null && filed !== undefined) {
    return (
      <span className="tnum whitespace-nowrap text-xs">{formatApproxEur(filed, currency ?? "EUR")}</span>
    );
  }
  if (estimateRange) {
    const range = formatMoneyRange(estimateRange[0], estimateRange[1]);
    return (
      <span
        className={cn("tnum whitespace-nowrap text-xs text-ink-dim", lowConfCls)}
        title={`${range} est.${estimateBasis ? ` — ${estimateBasis}` : " — benchmark estimate"}`}
      >
        {range}
        <span className="text-ink-faint"> est.</span>
      </span>
    );
  }
  return <Dash />;
}

function employeesText(row: ScreenerRow): string {
  if (row.employeesCount !== null) return String(row.employeesCount);
  if (row.employeesMin !== null && row.employeesMax !== null) {
    return `${row.employeesMin}–${row.employeesMax}`;
  }
  return "—";
}

export interface ColumnCallbacks {
  onToggleExpand: (key: number) => void;
}

export function buildScreenerColumns(
  meta: ScreenerColumnMeta[],
  density: Density,
  cb: ColumnCallbacks,
): DataTableColumn<ScreenerRow>[] {
  const compact = density === "compact";

  const cells: Record<string, (row: ScreenerRow) => ReactNode> = {
    company: (row) => (
      <span className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-sm font-medium text-ink group-hover:text-accent">{row.name}</span>
            {row.watched ? (
              <Eye size={12} aria-label="Watched" className="shrink-0 text-accent" />
            ) : null}
            {row.pipelineStage ? (
              <KanbanSquare
                size={12}
                aria-label={`In pipeline: ${row.pipelineStage.replace("_", " ")}`}
                className="shrink-0 text-tier-b"
              />
            ) : null}
          </span>
          {!compact ? (
            <span className="block truncate font-mono text-[10px] text-ink-faint">
              {[row.city, row.registryKey].filter(Boolean).join(" · ")}
            </span>
          ) : null}
        </span>
        <span className="shrink-0 font-mono text-[10px] font-medium uppercase text-ink-faint">{row.country}</span>
      </span>
    ),
    dealScore: (row) => (
      <button
        type="button"
        title={
          row.score?.statusReason ??
          (row.score ? "DealScore — open breakdown" : "Not scored yet — run a scan")
        }
        aria-label="Open score breakdown"
        onClick={(e) => {
          e.stopPropagation();
          cb.onToggleExpand(row.id);
        }}
        className="cursor-pointer rounded-sm outline-offset-2 focus-visible:outline focus-visible:outline-accent"
      >
        <ScoreBadge score={row.score?.dealScore} tier={row.score?.tier} dc={row.score?.dc} />
      </button>
    ),
    dims: (row) =>
      row.score ? (
        <DimensionBars
          dims={row.score.dims.map((d) => ({ id: d.id, score: d.score, confidence: d.confidence }))}
        />
      ) : (
        <Dash />
      ),
    status: (row) =>
      row.score ? (
        row.score.status === "ranked" ? (
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[11px] text-ink-dim">
            <span className="size-1.5 shrink-0 rounded-full bg-tier-a" aria-hidden />
            Ranked
          </span>
        ) : (
          <StatusBadge status={row.score.status} reason={row.score.statusReason} />
        )
      ) : (
        <span className="text-[11px] text-ink-faint">Not scored</span>
      ),
    flags: (row) => (row.score && row.score.flags.length > 0 ? <FlagChips flags={row.score.flags} max={2} /> : <Dash />),
    ebitda: (row) => (
      <MoneyCell
        filed={row.fin?.ebitdaEur}
        currency={row.fin?.currency}
        estimateRange={
          row.estimate ? [row.estimate.netIncomeLowEur, row.estimate.netIncomeHighEur] : undefined
        }
        estimateBasis={row.estimate ? `profit basis; ${row.estimate.basis}` : undefined}
      />
    ),
    revenue: (row) => (
      <MoneyCell
        filed={row.fin?.revenueEur}
        currency={row.fin?.currency}
        estimateRange={row.estimate ? [row.estimate.revenueLowEur, row.estimate.revenueHighEur] : undefined}
        estimateBasis={row.estimate?.basis}
      />
    ),
    employees: (row) => <span className="tnum text-xs">{employeesText(row)}</span>,
    region: (row) => (
      <span className="truncate text-xs text-ink-dim">{row.region ?? row.city ?? "—"}</span>
    ),
    industry: (row) => (
      <span
        className="truncate text-xs text-ink-dim"
        title={[row.industryLabel, row.industryCode].filter(Boolean).join(" · ") || undefined}
      >
        {row.industryLabel ?? row.industryCode ?? "—"}
      </span>
    ),
    margin: (row) => (
      <span className="tnum text-xs">{row.fin ? formatPercent(row.fin.margin) : "—"}</span>
    ),
    marginPeers: (row) => <FactorCell row={row} signalId="aq.fin.margin_vs_peers" />,
    trend: (row) => <FactorCell row={row} signalId="aq.fin.profit_trend" numeric />,
    equityRatio: (row) => (
      <span className="tnum text-xs">{row.fin ? formatPercent(row.fin.equityRatio) : "—"}</span>
    ),
    leverage: (row) => <FactorCell row={row} signalId="aq.fin.leverage_liabilities" />,
    ownerAge: (row) => {
      const f = factorOf(row, "cp.owner_age");
      // U10: brackets in the grid; the exact evidence lives in the popover.
      const bracket = ageBracket(row.ownerAge);
      if (!f) return <span className="tnum text-xs text-ink-dim">{bracket}</span>;
      return <FactorCell row={row} signalId="cp.owner_age" numeric display={() => bracket} />;
    },
    tenure: (row) => {
      const f = factorOf(row, "cp.tenure_founder");
      if (f) return <FactorCell row={row} signalId="cp.tenure_founder" numeric />;
      const y = yearsSince(row.incorporated ?? undefined);
      return <span className="tnum text-xs text-ink-dim">{y !== undefined ? `${y}y` : "—"}</span>;
    },
    successor: (row) => <FactorCell row={row} signalId="cp.no_successor_visible" />,
    forSale: (row) => (
      <FactorCell
        row={row}
        signalId="cp.for_sale_signals"
        display={(f) => (
          <>
            {f.value ?? Math.round(f.score)}
            {f.provenance[0] ? (
              <span className="text-ink-faint"> · {timeAgo(f.provenance[0].fetchedAt)}</span>
            ) : null}
          </>
        )}
      />
    ),
    stagnation: (row) => <FactorCell row={row} signalId="cp.stagnation" />,
    channel: (row) => <FactorCell row={row} signalId="cp.channel" />,
    patents: (row) => <FactorCell row={row} signalId="so.tech.patent_portfolio" numeric />,
    rnd: (row) => <FactorCell row={row} signalId="so.tech.rnd_intensity" numeric />,
    certs: (row) => <FactorCell row={row} signalId="so.diff.certification_depth" />,
    niche: (row) => <FactorCell row={row} signalId="so.diff.niche_leadership" />,
    story: (row) => {
      const p = row.score?.pillars.find((x) => x.id === "so.story");
      if (!p || p.score === null) return <Dash />;
      return (
        <span
          className={cn("tnum text-xs text-ink-dim", p.confidence < 0.5 && lowConfCls)}
          title={`Equity story pillar ${Math.round(p.score)} · confidence ${p.confidence.toFixed(2)} — expand the row for factors`}
        >
          {Math.round(p.score)}
        </span>
      );
    },
    resonance: (row) => <FactorCell row={row} signalId="so.story.market_resonance" />,
  };

  return meta.map((m) => ({
    id: m.id,
    label: m.label,
    title: m.title,
    width: m.width,
    numeric: m.numeric,
    sortId: m.sort,
    cell: cells[m.id] ?? (() => <Dash />),
  }));
}

// ------------------------------------------------------- row expansion (S10)

const DIM_ORDER = ["aq", "cp", "so"] as const;

/** Inline breakdown: dimensions → pillars with contributions; each factor
 * chip opens the canonical EvidencePopover (U2 levels 2–3). */
export function ScoreBreakdown({ row }: { row: ScreenerRow }) {
  const score = row.score;
  if (!score) {
    return (
      <p className="text-xs text-ink-dim">
        Not scored yet — run a scan from a buy-box to score this company against your thesis.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-2 text-xs text-ink-dim">
        <span className="font-medium text-ink">
          DealScore {score.dealScore !== null ? Math.round(score.dealScore) : "—"}
        </span>
        {score.dealScoreRaw !== null && score.dc !== null ? (
          <span className="tnum">
            = raw {Math.round(score.dealScoreRaw)} × (0.5 + 0.5 × DC {score.dc.toFixed(2)})
          </span>
        ) : null}
        {score.dc !== null ? <ConfidenceIndicator dc={score.dc} showValue /> : null}
        {score.statusReason ? <span className="text-ink-faint">· {score.statusReason}</span> : null}
        {/* Assistant affordance (R-09): narrated walk-through of this score. */}
        <AskAiButton
          prompt={assistantPrompts.explainScore(row.name)}
          className="ml-auto"
          title="Ask the assistant to walk through this score's factors, gates and missing data"
        >
          Explain this score
        </AskAiButton>
      </div>
      {score.flags.length > 0 ? <FlagChips flags={score.flags} max={6} /> : null}
      <div className="grid gap-3 md:grid-cols-3">
        {DIM_ORDER.map((dimId) => {
          const dim = score.dims.find((d) => d.id === dimId);
          const pillars = score.pillars.filter((p) => p.dimension === dimId);
          const factors = score.factors.filter((f) => f.dimension === dimId);
          return (
            <section key={dimId} className="rounded-lg border border-edge bg-panel px-3 py-2.5">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-[11px] font-medium uppercase tracking-wider text-ink-faint">
                  {dim?.label ?? dimId.toUpperCase()}
                </span>
                <span
                  className={cn(
                    "tnum text-sm font-semibold",
                    dim?.score != null ? scoreColor(dim.score) : "text-ink-faint",
                  )}
                >
                  {dim?.score != null ? Math.round(dim.score) : "—"}
                </span>
              </div>
              {pillars.length > 0 ? (
                <ul className="mt-1.5 flex flex-col gap-1">
                  {pillars.map((p) => (
                    <li key={p.id} className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="truncate text-ink-dim">{p.label}</span>
                      <span className="tnum shrink-0 text-ink-faint">
                        {p.score !== null ? Math.round(p.score) : "—"}
                        <span className="ml-1 text-ink-faint">×{(p.effectiveWeight * 100).toFixed(0)}%</span>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
              {factors.length > 0 ? (
                <div className="mt-2 flex flex-wrap gap-1 border-t border-edge pt-2">
                  {factors.map((f) => (
                    <EvidencePopover key={f.signalId} factor={f} flags={score.flags}>
                      <span
                        className={cn(
                          "inline-flex cursor-pointer items-center gap-1 rounded-full border border-edge2 bg-panel2 px-1.5 py-0.5 text-[10px] text-ink-dim hover:border-accent/50",
                          f.confidence < 0.5 && "text-ink-faint",
                        )}
                        title={`${f.label} — open evidence`}
                      >
                        <span className="max-w-36 truncate">{f.label}</span>
                        <span className={cn("tnum font-semibold", scoreColor(f.score))}>{Math.round(f.score)}</span>
                      </span>
                    </EvidencePopover>
                  ))}
                </div>
              ) : (
                <p className="mt-2 border-t border-edge pt-2 text-[10px] text-ink-faint">
                  No factors with data yet — enrichment raises coverage.
                </p>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
