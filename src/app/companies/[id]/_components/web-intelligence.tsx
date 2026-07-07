import { Globe } from "lucide-react";
import type { WebFact } from "@/lib/types";
import { describeWebFact } from "@/lib/web-facts";
import { formatDate, timeAgo } from "@/lib/format";
import { SourceTag } from "@/components/source-tag";
import { Card, CardHeader } from "@/components/ui";

/**
 * Web-derived facts (R-04 scope 3): every extracted fact with its snippet
 * quote, source URL (full target visible, security §6.4 link rules — inside
 * the SourceTag detail), and scan date. Observed-absent facts render as
 * explicit "none found" states, never hidden (U9). Unknown future signal
 * keys render generically via describeWebFact.
 */
export function WebIntelligenceCard({
  facts,
  website,
  webScannedAt,
  probeNote,
}: {
  facts: WebFact[];
  website: string | null;
  webScannedAt: string | null;
  /** Homepage-probe summary (e.g. copyright freshness), when available. */
  probeNote?: string;
}) {
  const crawl = facts.find((f) => f.key === "crawl");
  const rows = facts.filter((f) => f.key !== "crawl").map((f) => ({ fact: f, d: describeWebFact(f.key, f.value) }));
  const present = rows.filter((r) => !r.d.absent);
  const absent = rows.filter((r) => r.d.absent);
  const scannedAt = webScannedAt ?? crawl?.fetchedAt ?? null;
  const crawlText = crawl ? describeWebFact(crawl.key, crawl.value).text : null;

  return (
    <Card>
      <CardHeader
        title="Website intelligence"
        subtitle={
          scannedAt
            ? `Deterministic extraction from the company's own site · scanned ${timeAgo(scannedAt)} (${formatDate(scannedAt)})${crawlText ? ` · ${crawlText}` : ""}${probeNote ? ` · ${probeNote}` : ""}`
            : probeNote ?? "Deterministic extraction from the company's own site"
        }
      />
      {rows.length === 0 ? (
        <div className="flex flex-col items-start gap-1 px-4 py-6">
          <div className="flex items-center gap-1.5 text-xs text-ink-dim">
            <Globe size={13} aria-hidden />
            {website ? "No website scan stored yet." : "No website is known for this company yet."}
          </div>
          <p className="text-[11px] leading-relaxed text-ink-faint">
            {website
              ? "Run Enrich data (above) — the scan crawls the site politely and stores each extracted fact with its snippet and URL."
              : "Enrich data probes the registries for a website or contact domain first; facts appear here once a scan succeeds."}
          </p>
        </div>
      ) : (
        <>
          <ul className="divide-y divide-edge">
            {present.map(({ fact, d }) => (
              <li key={fact.key} className="flex flex-col gap-1 px-4 py-2.5">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  <span className="text-xs font-medium text-ink">{d.label}</span>
                  <SourceTag
                    source="websignal"
                    fetchedAt={fact.fetchedAt}
                    kind="web"
                    snippets={fact.evidence}
                    align="right"
                  />
                </div>
                <span className="text-xs text-ink-dim">{d.text}</span>
                {d.items && d.items.length > 0 ? (
                  <span className="flex flex-wrap gap-1">
                    {d.items.map((item) => (
                      <span
                        key={item}
                        className="inline-flex items-center rounded-full border border-edge2 bg-panel2 px-1.5 py-0.5 text-[10px] text-ink-dim"
                      >
                        {item}
                      </span>
                    ))}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
          {absent.length > 0 ? (
            <div className="border-t border-edge px-4 py-2.5">
              <div className="text-[10px] font-medium uppercase tracking-wider text-ink-faint">
                Checked — none found on the crawled pages
              </div>
              <ul className="mt-1.5 grid gap-x-4 gap-y-1 sm:grid-cols-2">
                {absent.map(({ fact, d }) => (
                  <li key={fact.key} className="flex min-w-0 items-center justify-between gap-2">
                    <span className="truncate text-[11px] text-ink-faint" title={`${d.label} — ${d.text}`}>
                      {d.label}
                    </span>
                    <SourceTag
                      source="websignal"
                      fetchedAt={fact.fetchedAt}
                      kind="web"
                      snippets={fact.evidence}
                      note={d.text}
                      align="right"
                    />
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      )}
    </Card>
  );
}
