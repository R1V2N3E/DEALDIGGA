import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, ExternalLink, Globe, Landmark, Mail, Phone } from "lucide-react";
import { getDb } from "@/db";
import { getCompanyDetail } from "@/db/queries";
import { bundleToNormalized, mergeFinancialRows } from "@/db/mappers";
import { extractFacts } from "@/ai/context";
import { profitEur } from "@/scoring";
import type { Provenance, ScoreSignal } from "@/lib/types";
import { toEur } from "@/lib/fx";
import {
  ageFromBirthDate,
  countryFlag,
  countryName,
  formatDate,
  formatMoney,
  timeAgo,
} from "@/lib/format";
import { Badge, Card, CardHeader } from "@/components/ui";
import {
  AddToPipelineButton,
  AiWorkspace,
  DealCalculator,
  EnrichButton,
  ScorePanel,
  type ScoreRowProps,
} from "@/components/company-panels";

export const dynamic = "force-dynamic";

export default async function CompanyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const detail = getCompanyDetail(getDb(), Number(id));
  if (!detail) notFound();

  const { bundle, scores, docs, pipeline } = detail;
  const c = bundle.company;
  const nc = bundleToNormalized(bundle);
  const facts = extractFacts(nc);
  const years = mergeFinancialRows(bundle.financials);
  const latest = years[0];
  const latestProfit = latest ? profitEur(latest) : undefined;

  const scoreRows: ScoreRowProps[] = scores
    .sort((a, b) => b.composite - a.composite)
    .map((s) => ({
      thesisId: s.thesisId,
      thesisName: s.thesisName,
      fit: s.fit,
      sellability: s.sellability,
      confidence: s.confidence,
      composite: s.composite,
      signals: JSON.parse(s.signalsJson) as ScoreSignal[],
      computedAt: s.computedAt,
    }));

  const provenance = (() => {
    try {
      return JSON.parse(c.provJson) as Record<string, Provenance>;
    } catch {
      return {};
    }
  })();
  const sources = [...new Set(Object.values(provenance).map((p) => p.source))];

  const officers = bundle.officers
    .filter((o) => o.active)
    .map((o) => ({ ...o, age: ageFromBirthDate(o.birthDate ?? undefined) }))
    .sort((a, b) => (b.age ?? 0) - (a.age ?? 0));

  const defaultProfit =
    latestProfit?.value ??
    (facts.estimate ? (facts.estimate.netIncomeLowEur + facts.estimate.netIncomeHighEur) / 2 : 500_000);

  const chartYears = [...years].sort((a, b) => a.year - b.year).slice(-5);
  const chartMax = Math.max(
    1,
    ...chartYears.flatMap((y) => [
      Math.abs(toEur(y.revenue ?? 0, y.currency) ?? 0),
      Math.abs(toEur(y.netIncome ?? 0, y.currency) ?? 0),
    ]),
  );

  return (
    <div className="mx-auto max-w-7xl">
      <Link href="/discovery" className="inline-flex items-center gap-1 text-xs text-ink-dim hover:text-ink">
        <ArrowLeft size={13} /> Back to discovery
      </Link>

      <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-3">
            <span className="text-2xl">{countryFlag(c.country)}</span>
            <h1 className="truncate text-2xl font-bold tracking-tight">{c.name}</h1>
            {c.status ? (
              <Badge tone={c.status === "active" ? "green" : "rose"}>{c.status}</Badge>
            ) : null}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-dim">
            <span>{[c.industryLabel, c.industryCode && `(${c.industryCode})`].filter(Boolean).join(" ")}</span>
            <span>·</span>
            <span>
              {[c.city, countryName(c.country)].filter(Boolean).join(", ")}
            </span>
            {c.incorporated ? (
              <>
                <span>·</span>
                <span>founded {formatDate(c.incorporated)}</span>
              </>
            ) : null}
            {facts.employeesText ? (
              <>
                <span>·</span>
                <span>{facts.employeesText}</span>
              </>
            ) : null}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
            {c.registryUrl ? (
              <a
                href={c.registryUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-sky2 hover:underline"
              >
                <Landmark size={12} /> Registry record <ExternalLink size={10} />
              </a>
            ) : null}
            {c.website ? (
              <a
                href={/^https?:/.test(c.website) ? c.website : `https://${c.website}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-sky2 hover:underline"
              >
                <Globe size={12} /> {c.website} <ExternalLink size={10} />
              </a>
            ) : null}
            {c.email ? (
              <span className="inline-flex items-center gap-1 text-ink-dim">
                <Mail size={12} /> {c.email}
              </span>
            ) : null}
            {c.phone ? (
              <span className="inline-flex items-center gap-1 text-ink-dim">
                <Phone size={12} /> {c.phone}
              </span>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <EnrichButton companyId={c.id} />
          <AddToPipelineButton companyId={c.id} currentStage={pipeline?.stage} />
        </div>
      </div>

      <div className="mt-5 grid gap-4 lg:grid-cols-3">
        <div className="flex flex-col gap-4 lg:col-span-2">
          <ScorePanel scores={scoreRows} />

          <Card>
            <CardHeader
              title="Financials"
              subtitle={
                years.length > 0
                  ? `Filed accounts · latest ${years[0].year}${latestProfit ? ` · profit basis ${formatMoney(latestProfit.value)} (${latestProfit.basis})` : ""}`
                  : "No filed accounts available from the connected registries"
              }
            />
            {years.length > 0 ? (
              <div className="grid gap-4 p-4 md:grid-cols-2">
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-left text-[10px] uppercase tracking-wider text-ink-faint">
                        <th className="py-1.5 pr-3 font-medium">Year</th>
                        <th className="py-1.5 pr-3 text-right font-medium">Revenue</th>
                        <th className="py-1.5 pr-3 text-right font-medium">EBITDA</th>
                        <th className="py-1.5 pr-3 text-right font-medium">Net income</th>
                        <th className="py-1.5 text-right font-medium">Equity</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-edge">
                      {years.slice(0, 6).map((y) => (
                        <tr key={y.year} className="tnum">
                          <td className="py-1.5 pr-3 font-medium">{y.year}</td>
                          <td className="py-1.5 pr-3 text-right">
                            {y.revenue !== undefined ? formatMoney(y.revenue, y.currency) : "—"}
                          </td>
                          <td className="py-1.5 pr-3 text-right">
                            {y.ebitda !== undefined ? formatMoney(y.ebitda, y.currency) : "—"}
                          </td>
                          <td className="py-1.5 pr-3 text-right">
                            {y.netIncome !== undefined ? formatMoney(y.netIncome, y.currency) : "—"}
                          </td>
                          <td className="py-1.5 text-right">
                            {y.equity !== undefined ? formatMoney(y.equity, y.currency) : "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="flex flex-col justify-end">
                  <svg viewBox="0 0 300 120" className="w-full">
                    {chartYears.map((y, i) => {
                      const bw = 300 / Math.max(1, chartYears.length);
                      const rev = Math.abs(toEur(y.revenue ?? 0, y.currency) ?? 0);
                      const net = Math.abs(toEur(y.netIncome ?? 0, y.currency) ?? 0);
                      const revH = (rev / chartMax) * 88;
                      const netH = (net / chartMax) * 88;
                      return (
                        <g key={y.year} transform={`translate(${i * bw}, 0)`}>
                          <rect x={bw / 2 - 14} y={100 - revH} width="12" height={revH} rx="2" fill="#38bdf8" opacity="0.75" />
                          <rect x={bw / 2 + 2} y={100 - netH} width="12" height={netH} rx="2" fill="#34d399" />
                          <text x={bw / 2} y="114" textAnchor="middle" fontSize="9" fill="#5b6878">
                            {y.year}
                          </text>
                        </g>
                      );
                    })}
                  </svg>
                  <div className="mt-1 flex items-center gap-3 text-[10px] text-ink-faint">
                    <span className="flex items-center gap-1">
                      <span className="size-2 rounded-sm bg-sky2/75" /> Revenue (EUR approx.)
                    </span>
                    <span className="flex items-center gap-1">
                      <span className="size-2 rounded-sm bg-accent" /> Net income
                    </span>
                  </div>
                </div>
              </div>
            ) : facts.estimate ? (
              <div className="p-4 text-sm text-ink-dim">
                <Badge tone="amber" className="mb-2">
                  Estimated
                </Badge>
                <p>
                  Benchmark estimate: revenue{" "}
                  <strong className="text-ink">
                    {formatMoney(facts.estimate.revenueLowEur)}–{formatMoney(facts.estimate.revenueHighEur)}
                  </strong>
                  , net income{" "}
                  <strong className="text-ink">
                    {formatMoney(facts.estimate.netIncomeLowEur)}–{formatMoney(facts.estimate.netIncomeHighEur)}
                  </strong>
                  .
                </p>
                <p className="mt-1 text-xs text-ink-faint">Basis: {facts.estimate.basis}</p>
              </div>
            ) : (
              <div className="p-4 text-xs text-ink-faint">
                No accounts and no estimation basis (needs headcount + industry). Try Enrich.
              </div>
            )}
          </Card>

          <AiWorkspace companyId={c.id} thesisId={scoreRows[0]?.thesisId} docs={docs} />
        </div>

        <div className="flex flex-col gap-4">
          <Card>
            <CardHeader title="Leadership" subtitle={`${officers.length} active registered officers`} />
            {officers.length === 0 ? (
              <div className="px-4 py-5 text-xs text-ink-faint">
                No officer data yet — Enrich pulls registry leadership where available.
              </div>
            ) : (
              <ul className="divide-y divide-edge">
                {officers.slice(0, 10).map((o) => (
                  <li key={o.id} className="flex items-center justify-between gap-2 px-4 py-2.5">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium">{o.name}</div>
                      <div className="truncate text-[11px] text-ink-faint">{o.role}</div>
                    </div>
                    {o.age !== undefined ? (
                      <Badge tone={o.age >= 60 ? "amber" : "neutral"}>~{o.age} yrs</Badge>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card>
            <CardHeader title="Ownership & signals" />
            <div className="flex flex-col gap-2.5 p-4 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-ink-faint">Ownership</span>
                <span className="text-right text-ink-dim">{facts.ownership ?? "Unknown — enrich to check"}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-ink-faint">Web presence</span>
                <span className="text-right text-ink-dim">{facts.webNote ?? "Not probed yet"}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-ink-faint">Registry ID</span>
                <span className="tnum text-ink-dim">{c.registryId ?? c.registryKey}</span>
              </div>
              {c.lei ? (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-ink-faint">LEI</span>
                  <span className="tnum text-ink-dim">{c.lei}</span>
                </div>
              ) : null}
              <div className="flex items-center justify-between gap-2">
                <span className="text-ink-faint">Last synced</span>
                <span className="text-ink-dim">{timeAgo(c.lastSyncedAt)}</span>
              </div>
            </div>
          </Card>

          <DealCalculator
            defaultProfit={defaultProfit}
            defaultMultiple={4.5}
            isEstimate={latestProfit === undefined}
          />

          <Card>
            <CardHeader title="Provenance" subtitle="Every field traces to a public source" />
            <div className="flex flex-col gap-2 p-4">
              <div className="flex flex-wrap gap-1.5">
                {sources.map((s) => (
                  <Badge key={s} tone="sky">
                    {s}
                  </Badge>
                ))}
              </div>
              <ul className="mt-1 flex flex-col gap-1.5 text-[11px] text-ink-faint">
                {Object.entries(provenance)
                  .slice(0, 8)
                  .map(([field, p]) => (
                    <li key={field} className="truncate">
                      <span className="text-ink-dim">{field}</span> ← {p.source} · {timeAgo(p.fetchedAt)}
                    </li>
                  ))}
              </ul>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
