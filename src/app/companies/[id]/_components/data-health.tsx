import type { Provenance, ScoreFlag, ScoreStatus } from "@/lib/types";
import { dcMultiplier } from "@/lib/evidence";
import { accountsFreshness, expectedAccountsYear } from "@/lib/freshness";
import { formatDateTime, timeAgo } from "@/lib/format";
import { ConfidenceIndicator, FlagChips, StatusBadge, STATUS_LABELS } from "@/components/score";
import { SourceTag } from "@/components/source-tag";
import { Card } from "@/components/ui";

/**
 * Data-health strip (R-04 scope 4): per-source freshness at a glance —
 * last registry sync per source, last webscan, latest accounts year — plus
 * the DataConfidence multiplier with its formula and the scoring lifecycle
 * status with its reason and flags. Server-rendered from stored rows only.
 */

export interface DataHealthProps {
  provenance: Record<string, Provenance>;
  lastSyncedAt: string;
  webScannedAt: string | null;
  /** Latest year across stored financial rows, with its source. */
  accounts?: { year: number; source: string; ref: string; fetchedAt: string };
  /** Primary (highest-DealScore) stored score row, if any. */
  score?: {
    thesisName: string | null;
    status: ScoreStatus;
    statusReason?: string;
    dc: number;
    flags: ScoreFlag[];
  };
}

function Segment({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-[10px] font-medium uppercase tracking-wider text-ink-faint">{label}</span>
      <span className="flex min-w-0 flex-wrap items-center gap-1.5">{children}</span>
    </div>
  );
}

export function DataHealthStrip({ provenance, lastSyncedAt, webScannedAt, accounts, score }: DataHealthProps) {
  // Latest fetch per registry source across all provenance-tagged fields.
  const bySource = new Map<string, Provenance>();
  for (const p of Object.values(provenance)) {
    if (p.source === "websignal") continue; // shown as the webscan segment
    const cur = bySource.get(p.source);
    if (!cur || p.fetchedAt > cur.fetchedAt) bySource.set(p.source, p);
  }

  const accountsState = accountsFreshness(accounts?.year);

  return (
    <Card className="flex flex-wrap items-start gap-x-6 gap-y-3 px-4 py-3">
      <Segment label="Registry sources">
        {bySource.size === 0 ? (
          <span className="text-xs text-ink-faint">—</span>
        ) : (
          [...bySource.entries()].map(([source, p]) => (
            <SourceTag key={source} source={source} fetchedAt={p.fetchedAt} refValue={p.ref} />
          ))
        )}
        <span
          className="tnum text-[10px] text-ink-faint"
          title={`Last full sync of this record — ${formatDateTime(lastSyncedAt)}`}
        >
          synced {timeAgo(lastSyncedAt)}
        </span>
      </Segment>

      <Segment label="Filed accounts">
        {accounts ? (
          <>
            <span className="tnum text-xs text-ink">{accounts.year}</span>
            {accountsState !== "fresh" ? (
              <span className="text-[10px] text-ink-faint">
                {accountsState === "aging"
                  ? `FY${expectedAccountsYear()} expected soon`
                  : `behind — FY${expectedAccountsYear()} should be filed`}
              </span>
            ) : null}
            <SourceTag
              source={accounts.source}
              fetchedAt={accounts.fetchedAt}
              refValue={accounts.ref}
              kind="accounts"
              note={`filed accounts ${accounts.year}`}
            />
          </>
        ) : (
          <span className="text-xs text-ink-faint">none on file</span>
        )}
      </Segment>

      <Segment label="Website scan">
        {webScannedAt ? (
          <SourceTag source="websignal" fetchedAt={webScannedAt} kind="web" />
        ) : (
          <span className="text-xs text-ink-faint">not scanned yet</span>
        )}
      </Segment>

      {score ? (
        <>
          <Segment label="DataConfidence">
            <span className="tnum text-xs font-semibold text-ink">{score.dc.toFixed(2)}</span>
            <ConfidenceIndicator dc={score.dc} />
            <span
              className="tnum text-[10px] text-ink-faint"
              title="DataConfidence qualifies the composite: DealScore = raw × (0.5 + 0.5·DC)"
            >
              → ×{dcMultiplier(score.dc).toFixed(2)} (0.5 + 0.5·DC)
            </span>
          </Segment>
          <Segment label={`Status · ${score.thesisName ?? "buy-box"}`}>
            {score.status === "ranked" ? (
              <span className="text-xs text-ink-dim">{STATUS_LABELS.ranked}</span>
            ) : (
              <StatusBadge status={score.status} reason={score.statusReason} />
            )}
            {score.statusReason ? (
              <span className="max-w-72 truncate text-[11px] text-ink-faint" title={score.statusReason}>
                {score.statusReason}
              </span>
            ) : null}
            {score.flags.length > 0 ? <FlagChips flags={score.flags} max={3} /> : null}
          </Segment>
        </>
      ) : (
        <Segment label="Status">
          <span className="text-xs text-ink-faint">not scored yet — run a scan from a buy-box</span>
        </Segment>
      )}
    </Card>
  );
}
