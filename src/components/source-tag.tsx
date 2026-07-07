import type { ReactNode } from "react";
import { formatDate, formatDateTime, timeAgo } from "@/lib/format";
import { freshnessState, sourceKind, sourceLabel, type FreshnessKind } from "@/lib/freshness";
import { cn } from "./ui";

/**
 * SourceTag (ux charter §5): compact origin chip — source, retrieval/filing
 * date (relative, absolute on hover), freshness state — attachable to any
 * displayed field. One click opens the full provenance detail: followable
 * ref with the full target visible (security charter §6.4), extraction
 * method, and grounding snippets for web-derived facts. Server-compatible
 * (details/summary, no hooks); unknown source ids render generically.
 */

export interface SourceTagProps {
  source: string;
  fetchedAt?: string | null;
  /** Followable reference: URL or record locator (framework §7.5 provenance.ref). */
  refValue?: string | null;
  /** Volatility class for freshness display; defaults from the source id. */
  kind?: FreshnessKind;
  /** Extraction method when stored (structured_parse, deterministic, …). */
  method?: string;
  /** Grounding snippets for web-derived facts ({url, snippet} evidence). */
  snippets?: { url: string; snippet: string }[];
  /** Extra origin context, e.g. "filed accounts 2024" or an estimation basis. */
  note?: string;
  /** Panel edge alignment; use "right" near the right viewport/card edge. */
  align?: "left" | "right";
  className?: string;
}

function isHttp(ref: string): boolean {
  return /^https?:\/\//.test(ref);
}

/** External link with its full target visible (security charter §6.4). */
export function ExternalRef({ href, children }: { href: string; children?: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="break-all text-sky2 underline-offset-2 hover:underline"
    >
      {children ?? href}
    </a>
  );
}

export function SourceTag({
  source,
  fetchedAt,
  refValue,
  kind,
  method,
  snippets,
  note,
  align = "left",
  className,
}: SourceTagProps) {
  const label = sourceLabel(source);
  const state = fetchedAt ? freshnessState(fetchedAt, kind ?? sourceKind(source)) : "stale";
  const hasDetail = Boolean(refValue || method || (snippets && snippets.length > 0) || note);

  const chip = (
    <span
      className={cn(
        "inline-flex max-w-full items-center gap-1 rounded-sm border border-edge bg-panel2/60 px-1.5 py-px font-mono text-xs",
        state === "fresh" ? "text-ink-dim" : "text-ink-faint",
      )}
      title={`${label.long}${fetchedAt ? ` — fetched ${formatDateTime(fetchedAt)}` : ""} · ${state}`}
    >
      <span className="truncate">{label.short}</span>
      {fetchedAt ? <span className="tnum shrink-0">· {timeAgo(fetchedAt)}</span> : null}
      {state === "stale" ? <span className="shrink-0 uppercase tracking-wide text-[10px]">stale</span> : null}
    </span>
  );

  if (!hasDetail) return <span className={className}>{chip}</span>;

  return (
    <details data-popover className={cn("group relative inline-block max-w-full align-middle", className)}>
      <summary className="cursor-pointer list-none rounded-sm outline-offset-2 focus-visible:outline focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
        {chip}
      </summary>
      <div
        className={cn(
          "anim-fade-up absolute top-full z-30 mt-1 w-72 rounded-lg border border-edge2 bg-panel2 p-3 text-left shadow-pop",
          align === "right" ? "right-0" : "left-0",
        )}
      >
        <div className="text-xs font-medium text-ink">{label.long}</div>
        <dl className="mt-2 flex flex-col gap-1 text-[11px] text-ink-dim">
          {fetchedAt ? (
            <div className="flex items-baseline justify-between gap-2">
              <dt className="shrink-0 text-ink-faint">Retrieved</dt>
              <dd className="tnum text-right">
                {formatDate(fetchedAt)} <span className="text-ink-faint">({state})</span>
              </dd>
            </div>
          ) : null}
          {method ? (
            <div className="flex items-baseline justify-between gap-2">
              <dt className="shrink-0 text-ink-faint">Method</dt>
              <dd className="font-mono">{method}</dd>
            </div>
          ) : null}
          {note ? (
            <div className="flex items-baseline justify-between gap-2">
              <dt className="shrink-0 text-ink-faint">Basis</dt>
              <dd className="text-right">{note}</dd>
            </div>
          ) : null}
          {refValue ? (
            <div>
              <dt className="text-ink-faint">Reference</dt>
              <dd className="mt-0.5">
                {isHttp(refValue) ? (
                  <ExternalRef href={refValue} />
                ) : (
                  <span className="break-all font-mono text-ink-dim">{refValue}</span>
                )}
              </dd>
            </div>
          ) : null}
        </dl>
        {snippets && snippets.length > 0 ? (
          <div className="mt-2 flex flex-col gap-2 border-t border-edge pt-2">
            {snippets.map((s, i) => (
              <figure key={i} className="text-[11px]">
                <blockquote className="border-l-2 border-edge2 pl-2 italic leading-relaxed text-ink-dim">
                  “{s.snippet}”
                </blockquote>
                <figcaption className="mt-1">
                  {isHttp(s.url) ? (
                    <ExternalRef href={s.url} />
                  ) : (
                    <span className="break-all font-mono text-ink-faint">{s.url}</span>
                  )}
                </figcaption>
              </figure>
            ))}
          </div>
        ) : null}
      </div>
    </details>
  );
}
