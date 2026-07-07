import { ChevronRight, CircleDashed } from "lucide-react";
import type { DealScoreResult } from "@/lib/types";
import { buildEvidenceTree, type PillarNode, type RegistryMeta } from "@/lib/evidence";
import { ConfidenceIndicator, EvidencePopover, FlagChip, MiniBar, scoreColor } from "./score";
import { cn } from "./ui";

/**
 * Evidence explorer (R-04, ux charter U2/U3): renders the stored §7.5
 * evidence tree — dimension → pillar → factor list → factor detail — with
 * exactly one action per disclosure level. Everything comes verbatim from
 * the persisted DealScoreResult (no recomputation); registry metadata only
 * names factors that were excluded for missing data. Unknown future pillar
 * or provenance kinds render generically.
 */
export function EvidenceTree({ result, meta }: { result: DealScoreResult; meta?: RegistryMeta }) {
  const tree = buildEvidenceTree(result, meta);
  return (
    <div className="flex flex-col gap-4">
      {tree.dimensions.map(({ dimension, pillars }) => (
        <section key={dimension.id} aria-label={dimension.label}>
          <div className="mb-1.5 flex items-baseline justify-between gap-2">
            <div className="text-[11px] font-semibold uppercase tracking-widest text-ink-faint">
              {dimension.label}
              <span className="tnum ml-2 font-normal normal-case tracking-normal">
                weight {(dimension.weight * 100).toFixed(0)}%
              </span>
            </div>
            <div className="flex items-center gap-2">
              <ConfidenceIndicator dc={dimension.confidence} />
              <span
                className={cn(
                  "tnum text-sm font-bold",
                  dimension.score !== undefined ? scoreColor(dimension.score) : "text-ink-faint",
                )}
              >
                {dimension.score !== undefined ? Math.round(dimension.score) : "—"}
              </span>
            </div>
          </div>
          {dimension.lowCoverage ? (
            <p className="mb-1.5 text-[11px] text-ink-faint">
              Low evidence coverage — only {Math.round(dimension.coverage * 100)}% of this dimension&apos;s
              weight has data; routed to enrichment rather than ranked (framework D1).
            </p>
          ) : null}
          <div className="flex flex-col gap-1">
            {pillars.map((node) => (
              <PillarDisclosure key={node.pillar.id} node={node} result={result} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function PillarDisclosure({ node, result }: { node: PillarNode; result: DealScoreResult }) {
  const { pillar } = node;
  const scoredCount = node.factors.length;
  return (
    <details className="group rounded-md border border-edge bg-panel2/30 open:bg-panel2/50">
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md px-2.5 py-1.5 outline-offset-2 focus-visible:outline focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
        <ChevronRight size={12} aria-hidden className="shrink-0 text-ink-faint transition-transform group-open:rotate-90" />
        <span className="min-w-0 flex-1 truncate text-xs text-ink-dim">
          {pillar.label}
          {node.synthetic ? (
            <span className="ml-1.5 font-mono text-[10px] text-ink-faint">new factor group</span>
          ) : null}
        </span>
        <span className="tnum hidden shrink-0 text-[10px] text-ink-faint sm:inline">
          {scoredCount} scored{node.missingWeightPct > 0 ? ` · ${node.missingWeightPct}% of weight missing` : ""}
        </span>
        <span className="tnum shrink-0 text-[10px] text-ink-faint">
          w {(pillar.weight * 100).toFixed(0)}%
          {Math.abs(pillar.effectiveWeight - pillar.weight) > 0.0005
            ? ` → ${(pillar.effectiveWeight * 100).toFixed(0)}%`
            : ""}
        </span>
        <span className="w-14 shrink-0">
          <MiniBar value={pillar.score} hatched={pillar.confidence < 0.5} />
        </span>
        {/* U9: a score never appears without its confidence companion. */}
        <ConfidenceIndicator dc={pillar.confidence} />
        <span className={cn("tnum w-7 shrink-0 text-right text-xs font-semibold", scoreColor(pillar.score))}>
          {Math.round(pillar.score)}
        </span>
      </summary>

      <div className="border-t border-edge px-2.5 pb-2 pt-1.5">
        {node.factors.length > 0 ? (
          <>
            <div className="tnum mb-1 hidden grid-cols-[minmax(0,1fr)_56px_30px_76px_48px_38px] items-center gap-2 text-[9px] uppercase tracking-wider text-ink-faint sm:grid">
              <span>Factor — click for evidence</span>
              <span />
              <span className="text-right">score</span>
              <span className="text-right">w → eff</span>
              <span className="text-right">contrib</span>
              <span className="text-right">conf</span>
            </div>
            <ul className="flex flex-col gap-1">
              {node.factors.map(({ factor, flags }) => (
                <li
                  key={factor.signalId}
                  className="grid grid-cols-[minmax(0,1fr)_56px_30px] items-center gap-2 sm:grid-cols-[minmax(0,1fr)_56px_30px_76px_48px_38px]"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    {/* U3: the factor label opens its §7.5 evidence detail. */}
                    <EvidencePopover factor={factor} flags={result.flags}>
                      <span
                        className={cn(
                          "block truncate text-left text-xs underline decoration-dotted decoration-edge2 underline-offset-2 hover:text-ink",
                          factor.confidence < 0.5 ? "text-ink-faint" : "text-ink-dim",
                        )}
                        title={`${factor.label} — open evidence`}
                      >
                        {factor.label}
                        {factor.estimated ? <span className="text-ink-faint"> est.</span> : null}
                      </span>
                    </EvidencePopover>
                    {flags.map((f, i) => (
                      <FlagChip key={`${f.id}-${i}`} flag={f} compact />
                    ))}
                  </span>
                  <MiniBar value={factor.score} hatched={factor.estimated || factor.confidence < 0.5} />
                  <span className={cn("tnum text-right text-xs font-semibold", scoreColor(factor.score))}>
                    {Math.round(factor.score)}
                  </span>
                  <span className="tnum hidden text-right text-[11px] text-ink-faint sm:inline">
                    {(factor.weight * 100).toFixed(0)}%
                    {Math.abs(factor.effectiveWeight - factor.weight) > 0.0005
                      ? ` → ${(factor.effectiveWeight * 100).toFixed(0)}%`
                      : ""}
                  </span>
                  <span className="tnum hidden text-right text-[11px] text-ink-dim sm:inline">
                    {factor.contribution.toFixed(1)}
                  </span>
                  <span className="tnum hidden text-right text-[11px] text-ink-faint sm:inline">
                    {factor.confidence.toFixed(2)}
                  </span>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="text-[11px] text-ink-faint">
            No factors computable yet for this pillar — enrichment raises coverage.
          </p>
        )}

        {node.missing.length > 0 ? (
          <ul className="mt-1.5 flex flex-col gap-0.5 border-t border-edge pt-1.5">
            {node.missing.map((m) => (
              <li key={m.signalId} className="flex items-start gap-1.5 text-[11px] text-ink-faint">
                <CircleDashed size={11} aria-hidden className="mt-0.5 shrink-0" />
                <span className="min-w-0">
                  {m.label} — not scored · missing: {m.missingInputs.join("; ")}
                  <span className="tnum"> · declared weight {(m.weight * 100).toFixed(0)}%</span>
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        {node.renormalized ? (
          <p className="tnum mt-1.5 text-[10px] text-ink-faint">
            {node.missingWeightPct}% of this pillar&apos;s declared factor weight had no data — remaining
            factor weights renormalized; the missing share reduces DataConfidence instead (framework §6.3).
          </p>
        ) : null}
      </div>
    </details>
  );
}
