import Link from "next/link";
import { sql } from "drizzle-orm";
import { ArrowRight, Bell, Building2, Crosshair, KanbanSquare, Sparkles } from "lucide-react";
import { getDb, schema } from "@/db";
import { dashboardData } from "@/db/queries";
import { scanStatus } from "@/connectors/scheduler";
import { SCREENER_STATUSES } from "@/lib/screener-params";
import { countryFlag, countryName, formatMoney, timeAgo } from "@/lib/format";
import { Badge, Card, CardHeader, EmptyState, StatCard } from "@/components/ui";
import { ScoreBadge } from "@/components/score";
import { ScanButton } from "@/components/scan-button";
import { FirstRunSetup } from "@/components/first-run";
import { DEFAULT_DC_MIN } from "@/scoring";

/**
 * Overview (R-10): the KPI/funnel/scan-status dashboard, moved here from `/`
 * when the home route became the AI conversation surface. This is the manual
 * "at a glance" companion — same honest numbers, no AI required.
 */

/** Funnel segment colors: only ranked/enrich carry meaning; the rest stay neutral. */
const STATUS_BAR_CLASS: Record<string, string> = {
  ranked: "bg-positive",
  enrich: "bg-sky2/70",
};

export const dynamic = "force-dynamic";

export const metadata = { title: "Overview" };

/** "in 23h" / "in 3d" for a future ISO timestamp; "due now" once reached. */
function inFuture(iso: string): string {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return "due now";
  const h = Math.ceil(ms / 3600_000);
  if (h < 48) return `in ${h}h`;
  return `in ${Math.ceil(h / 24)}d`;
}

/** One honest next action for the current state (P1-07 operating rhythm). */
function nextActionHint(data: ReturnType<typeof dashboardData>, autoScanOn: boolean): { text: string; href: string; label: string } | null {
  const activeTheses = data.theses.filter((t) => t.active);
  if (data.companyCount === 0) return null; // FirstRunSetup owns the empty state
  if (activeTheses.length === 0) {
    return { text: "No active buy-box — scans have nothing to match against.", href: "/theses", label: "Create a buy-box" };
  }
  if (data.newlyRankedCount > 0) {
    return {
      text: `${data.newlyRankedCount} compan${data.newlyRankedCount === 1 ? "y" : "ies"} newly ranked since you last cleared alerts.`,
      href: "/screener?status=ranked",
      label: "Review ranked targets",
    };
  }
  if (data.enrichQueueCount > 0) {
    return {
      text: `${data.enrichQueueCount} companies await enrichment before they can rank${
        autoScanOn ? " — the next auto-scan works the queue" : " — auto-scan is off, so the queue only moves on manual scans"
      }.`,
      href: autoScanOn ? "/screener?status=enrich" : "/settings",
      label: autoScanOn ? "See the queue" : "Enable auto-scan",
    };
  }
  const zeroRanked = activeTheses.find((t) => (data.rankedByThesis[t.id] ?? 0) === 0);
  if (zeroRanked) {
    return {
      text: `Buy-box "${zeroRanked.name}" has no ranked matches yet — evidence is still below the confidence floor.`,
      href: `/screener?thesis=${zeroRanked.id}`,
      label: "Inspect matches",
    };
  }
  return null;
}

export default function OverviewPage() {
  const db = getDb();
  const data = dashboardData(db);
  const scan = scanStatus(db);
  const activeTheses = data.theses.filter((t) => t.active);
  const maxCountry = Math.max(1, ...data.byCountry.map((c) => c.n));
  const hint = nextActionHint(data, scan.autoScan.enabled);

  // Enrichment funnel: where the scored universe sits on its way to ranked,
  // and how many enrich-queue companies are near the DC ranking floor (§7.2 D1).
  const statusCounts = Object.fromEntries(
    db
      .select({ status: schema.scores.status, n: sql<number>`count(distinct ${schema.scores.companyId})` })
      .from(schema.scores)
      .groupBy(schema.scores.status)
      .all()
      .map((r) => [r.status, r.n]),
  ) as Record<string, number>;
  const scoredTotal = Object.values(statusCounts).reduce((a, b) => a + b, 0);
  const nearFloor =
    db
      .select({ n: sql<number>`count(distinct ${schema.scores.companyId})` })
      .from(schema.scores)
      .where(
        sql`${schema.scores.status} = 'enrich' and ${schema.scores.dc} >= ${DEFAULT_DC_MIN - 0.1}`,
      )
      .get()?.n ?? 0;
  const funnel = SCREENER_STATUSES.map((s) => ({ ...s, n: statusCounts[s.id] ?? 0 })).filter((s) => s.n > 0);

  const statusLine = scan.runningSince
    ? `Scan running${scan.progress ? ` — ${scan.progress.phase}, ${scan.progress.queueProcessed} enriched this run` : "…"}`
    : [
        scan.lastCycle
          ? `Last scan ${timeAgo(scan.lastCycle.startedAt)} · ${
              scan.lastCycle.ok ? "done" : `failed — ${scan.lastCycle.error ?? "unknown error"}`
            }`
          : data.lastRun
            ? `Last scan ${timeAgo(data.lastRun.startedAt)} · ${data.lastRun.status}`
            : "No scans yet — run your first registry scan below.",
        data.enrichQueueCount > 0 ? `${data.enrichQueueCount} in enrichment queue` : null,
        scan.autoScan.enabled && scan.nextRunAt
          ? `next auto-scan ${inFuture(scan.nextRunAt)}`
          : "auto-scan off",
      ]
        .filter(Boolean)
        .join(" · ");

  return (
    <div className="mx-auto max-w-6xl">
      <div className="flex items-end justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Overview</h1>
          <p className="mt-0.5 text-sm text-ink-dim">{statusLine}</p>
        </div>
        {activeTheses[0] ? <ScanButton thesisId={activeTheses[0].id} label={`Scan "${activeTheses[0].name}"`} /> : null}
      </div>

      {hint ? (
        <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-accent/25 bg-accent/5 px-4 py-2.5">
          <span className="text-xs font-medium text-ink">Next action</span>
          <span className="min-w-0 flex-1 text-xs text-ink-dim">{hint.text}</span>
          <Link href={hint.href} className="flex shrink-0 items-center gap-1 text-xs text-accent hover:underline">
            {hint.label} <ArrowRight size={12} />
          </Link>
        </div>
      ) : null}

      <div className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard
          label="Target universe"
          value={data.companyCount}
          hint={
            data.enrichQueueCount > 0
              ? `${data.enrichQueueCount} in enrichment queue`
              : "companies from live registries"
          }
          accent="green"
        />
        <StatCard label="Active buy-boxes" value={activeTheses.length} hint={`${data.theses.length} total`} accent="sky" />
        <StatCard label="Pipeline deals" value={data.pipelineCount} hint="across all stages" accent="none" />
        <Link href="/alerts" className="block" aria-label="Triage alerts in the watchtower">
          <StatCard
            label="Unread alerts"
            value={data.unreadAlerts}
            hint={data.newlyRankedCount > 0 ? `${data.newlyRankedCount} newly ranked — triage` : "open watchtower"}
            accent={data.unreadAlerts > 0 ? "sky" : "none"}
          />
        </Link>
      </div>

      {scoredTotal > 0 ? (
        <Card className="mt-4">
          <CardHeader
            title="Enrichment progress"
            subtitle={`${statusCounts.ranked ?? 0} ranked · ${statusCounts.enrich ?? 0} in the enrichment queue${
              nearFloor > 0 ? ` (${nearFloor} within 0.10 of the DC ${DEFAULT_DC_MIN.toFixed(2)} ranking floor)` : ""
            }`}
            action={
              <Link href="/screener?status=enrich" className="flex items-center gap-1 text-xs text-accent hover:underline">
                Open queue <ArrowRight size={12} />
              </Link>
            }
          />
          <div className="p-4">
            <div className="flex h-2 w-full gap-px overflow-hidden rounded-full bg-panel2">
              {funnel.map((s) => (
                <div
                  key={s.id}
                  title={`${s.label}: ${s.n}`}
                  className={STATUS_BAR_CLASS[s.id] ?? "bg-edge2"}
                  style={{ width: `${(s.n / scoredTotal) * 100}%` }}
                />
              ))}
            </div>
            <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1">
              {funnel.map((s) => (
                <Link
                  key={s.id}
                  href={`/screener?status=${s.id}`}
                  className="flex items-center gap-1.5 text-xs text-ink-dim hover:text-ink hover:underline"
                >
                  <span className={`size-2 rounded-full ${STATUS_BAR_CLASS[s.id] ?? "bg-edge2"}`} />
                  {s.label} <span className="tnum text-ink-faint">{s.n}</span>
                </Link>
              ))}
            </div>
          </div>
        </Card>
      ) : null}

      {data.newlyRankedCount > 0 ? (
        <Card className="mt-4">
          <CardHeader
            title={
              <span className="flex items-center gap-2">
                <Sparkles size={15} /> Newly ranked
              </span>
            }
            subtitle={`${data.newlyRankedCount} since you last cleared alerts`}
            action={
              <Link href="/alerts" className="flex items-center gap-1 text-xs text-accent hover:underline">
                Review in watchtower <ArrowRight size={12} />
              </Link>
            }
          />
          <ul className="divide-y divide-edge">
            {data.newlyRanked.map((a) => {
              const inner = (
                <div className="flex items-start gap-2 px-4 py-2.5">
                  <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-accent" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium">{a.title}</div>
                    {a.body ? <div className="mt-0.5 truncate text-xs text-ink-faint">{a.body}</div> : null}
                  </div>
                  <span className="shrink-0 text-[11px] text-ink-faint">{timeAgo(a.createdAt)}</span>
                </div>
              );
              return (
                <li key={a.id} className="transition-colors hover:bg-panel2/50">
                  {a.companyId ? <Link href={`/companies/${a.companyId}`}>{inner}</Link> : inner}
                </li>
              );
            })}
          </ul>
        </Card>
      ) : null}

      {data.companyCount === 0 ? (
        <div className="mt-6">
          <FirstRunSetup hasThesis={data.theses.length > 0} firstThesisId={activeTheses[0]?.id} />
        </div>
      ) : (
        <div className="mt-6 grid gap-4 lg:grid-cols-3">
          <Card className="lg:col-span-2">
            <CardHeader
              title="Top targets"
              subtitle="Highest DealScore across your buy-boxes"
              action={
                <Link href="/screener" className="flex items-center gap-1 text-xs text-accent hover:underline">
                  Open screener <ArrowRight size={12} />
                </Link>
              }
            />
            {data.topTargets.length === 0 ? (
              <div className="p-4">
                <EmptyState
                  icon={<Building2 size={28} />}
                  title="Nothing scored yet"
                  body="Run a scan from a buy-box to pull live registry data and score it."
                />
              </div>
            ) : (
              <ul className="divide-y divide-edge">
                {data.topTargets.map((t) => (
                  <li key={t.id}>
                    <Link
                      href={`/companies/${t.id}`}
                      className="flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-panel2/60"
                    >
                      <span className="text-base">{countryFlag(t.country)}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{t.name}</span>
                        <span className="block truncate text-xs text-ink-faint">
                          {[t.industryLabel, t.city].filter(Boolean).join(" · ") || t.registryKey}
                        </span>
                      </span>
                      {t.profitEur !== undefined ? (
                        <span className="tnum hidden text-xs text-ink-dim sm:block">
                          {formatMoney(t.profitEur)} profit
                        </span>
                      ) : null}
                      {t.pipelineStage ? <Badge tone="sky">{t.pipelineStage.replace("_", " ")}</Badge> : null}
                      <ScoreBadge score={t.score?.dealScore} tier={t.score?.tier} dc={t.score?.dc} />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <div className="flex flex-col gap-4">
            <Card>
              <CardHeader title="Universe by country" subtitle="Live registry coverage" />
              <div className="flex flex-col gap-2 p-4">
                {data.byCountry
                  .sort((a, b) => b.n - a.n)
                  .map((c) => (
                    <div key={c.country} className="flex items-center gap-2">
                      <span className="w-6 text-sm">{countryFlag(c.country)}</span>
                      <span className="w-24 truncate text-xs text-ink-dim">{countryName(c.country)}</span>
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-panel2">
                        <div
                          className="h-full rounded-full bg-sky2/70"
                          style={{ width: `${(c.n / maxCountry) * 100}%` }}
                        />
                      </div>
                      <span className="tnum w-8 text-right text-xs text-ink-dim">{c.n}</span>
                    </div>
                  ))}
              </div>
            </Card>

            <Card>
              <CardHeader
                title="Watchtower"
                action={
                  <Link href="/alerts" className="flex items-center gap-1 text-xs text-accent hover:underline">
                    All alerts <ArrowRight size={12} />
                  </Link>
                }
              />
              {data.alerts.length === 0 ? (
                <div className="px-4 py-6 text-center text-xs text-ink-faint">
                  <Bell size={16} className="mx-auto mb-1.5" />
                  Alerts appear after your first scan.
                </div>
              ) : (
                <ul className="divide-y divide-edge">
                  {data.alerts.slice(0, 5).map((a) => (
                    <li key={a.id} className="px-4 py-2.5">
                      <div className="flex items-start gap-2">
                        <span
                          className={`mt-1.5 size-1.5 shrink-0 rounded-full ${a.read ? "bg-edge2" : "bg-accent"}`}
                        />
                        <div className="min-w-0">
                          <div className="truncate text-xs font-medium">{a.title}</div>
                          <div className="text-[11px] text-ink-faint">{timeAgo(a.createdAt)}</div>
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        </div>
      )}

      {activeTheses.length > 0 && data.companyCount > 0 ? (
        <Card className="mt-4">
          <CardHeader
            title="Buy-boxes"
            subtitle="Each thesis scans its own slice of the registries"
            action={
              <Link href="/theses" className="flex items-center gap-1 text-xs text-accent hover:underline">
                Manage <Crosshair size={12} />
              </Link>
            }
          />
          <div className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-3">
            {activeTheses.map((t) => {
              const countries = JSON.parse(t.countriesJson) as string[];
              return (
                <div key={t.id} className="card-lift rounded-lg border border-edge bg-panel2/40 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="truncate text-sm font-semibold">{t.name}</div>
                    <span className="text-xs">{countries.map(countryFlag).join(" ")}</span>
                  </div>
                  <div className="mt-1 line-clamp-2 min-h-8 text-xs text-ink-dim">
                    {t.description || "No description"}
                  </div>
                  <div className="mt-2 flex items-center justify-between">
                    <Link href={`/screener?thesis=${t.id}`} className="text-xs text-sky2 hover:underline">
                      View matches
                    </Link>
                    <ScanButton thesisId={t.id} label="Scan" variant="outline" />
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      ) : null}

      {data.pipelineCount > 0 ? (
        <Card className="mt-4">
          <CardHeader
            title="Pipeline snapshot"
            action={
              <Link href="/pipeline" className="flex items-center gap-1 text-xs text-accent hover:underline">
                Open board <KanbanSquare size={12} />
              </Link>
            }
          />
          <div className="flex flex-wrap gap-2 p-4">
            {Object.entries(data.stageCounts).map(([stage, n]) => (
              // A passed deal is not an error (§5 StagePill): zinc, never warm.
              <Badge key={stage} tone={stage === "closed" ? "green" : stage === "passed" ? "neutral" : "sky"}>
                {stage.replace("_", " ")} · {n}
              </Badge>
            ))}
          </div>
        </Card>
      ) : null}
    </div>
  );
}
