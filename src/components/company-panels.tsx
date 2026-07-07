"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import ReactMarkdown from "react-markdown";
import {
  Copy,
  FileText,
  KanbanSquare,
  Mail,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import { Badge, Button, Card, CardHeader, Input, Label, Select, Spinner, cn } from "./ui";
import { ConfidenceIndicator, FlagChip, ScoreRing, StatusBadge } from "./score";
import { EvidenceTree } from "./evidence-tree";
import { AskAiButton } from "./assistant/ask-ai";
import { assistantPrompts } from "@/lib/assistant";
import { computeDeal, DEFAULT_DEAL_ASSUMPTIONS } from "@/lib/valuation";
import { dcMultiplier, type RegistryMeta } from "@/lib/evidence";
import { formatMoney, formatDateTime } from "@/lib/format";
import type { DealScoreResult } from "@/lib/types";

// ---------------------------------------------------------------- actions

export function EnrichButton({ companyId }: { companyId: number }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const router = useRouter();
  async function run() {
    setBusy(true);
    setNote(null);
    try {
      const res = await fetch(`/api/companies/${companyId}/enrich`, { method: "POST" });
      const data = (await res.json()) as { enriched?: string[]; error?: string };
      if (!res.ok) throw new Error(data.error ?? "Enrich failed");
      setNote(
        data.enriched && data.enriched.length > 0
          ? `Enriched via ${data.enriched.join(", ")}`
          : "No new data available",
      );
      router.refresh();
    } catch (err) {
      setNote(err instanceof Error ? err.message : "Enrich failed");
    } finally {
      setBusy(false);
    }
  }
  return (
    <span className="inline-flex items-center gap-2">
      <Button onClick={run} disabled={busy}>
        {busy ? <Spinner className="size-3.5" /> : <RefreshCw size={14} />}
        {busy ? "Enriching…" : "Enrich data"}
      </Button>
      {note ? <span className="text-xs text-ink-dim">{note}</span> : null}
    </span>
  );
}

export function AddToPipelineButton({
  companyId,
  currentStage,
}: {
  companyId: number;
  currentStage?: string;
}) {
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  if (currentStage) {
    return <Badge tone="sky">In pipeline · {currentStage.replace("_", " ")}</Badge>;
  }
  async function add() {
    setBusy(true);
    try {
      await fetch("/api/pipeline", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ companyId }),
      });
      router.refresh();
    } finally {
      setBusy(false);
    }
  }
  return (
    <Button variant="primary" onClick={add} disabled={busy}>
      {busy ? <Spinner className="size-3.5" /> : <KanbanSquare size={14} />}
      Add to pipeline
    </Button>
  );
}

// ---------------------------------------------------------------- scores

export interface ScoreRowProps {
  thesisId: number;
  thesisName: string | null;
  result: DealScoreResult;
  computedAt: string;
}

export function ScorePanel({
  scores,
  meta,
  companyName,
}: {
  scores: ScoreRowProps[];
  meta?: RegistryMeta;
  /** Enables the "Explain this score" assistant affordance (R-09). */
  companyName?: string;
}) {
  const [selected, setSelected] = useState(0);
  const withResult = scores.filter((s) => s.result);
  if (withResult.length === 0) {
    return (
      <Card>
        <CardHeader
          title="Deal score"
          subtitle="Not scored under the current model yet — run a scan from a buy-box to (re)score this company"
        />
      </Card>
    );
  }
  const s = withResult[Math.min(selected, withResult.length - 1)];
  const r = s.result;
  const gatesFirst = [...r.flags]; // already ordered gate > cap > warn by the engine

  return (
    <Card>
      <CardHeader
        title="Deal score"
        subtitle={`Computed ${formatDateTime(s.computedAt)} · framework v${r.frameworkVersion}`}
        action={
          withResult.length > 1 ? (
            <Select value={selected} onChange={(e) => setSelected(Number(e.target.value))}>
              {withResult.map((row, i) => (
                <option key={row.thesisId} value={i}>
                  {row.thesisName ?? `Thesis ${row.thesisId}`}
                </option>
              ))}
            </Select>
          ) : (
            <Badge tone="neutral">{s.thesisName ?? "Buy-box"}</Badge>
          )
        }
      />

      <div className="flex flex-wrap items-center justify-around gap-3 border-b border-edge px-4 py-4">
        {r.dealScore !== undefined ? (
          <div className="flex flex-col items-center gap-1">
            <ScoreRing score={r.dealScore} size={64} label={`DealScore · tier ${r.tier}`} />
          </div>
        ) : (
          <div className="flex flex-col items-center gap-1 px-3">
            <span className="text-2xl font-bold text-ink-faint">—</span>
            <span className="text-[10px] uppercase tracking-wider text-ink-faint">No composite</span>
          </div>
        )}
        {r.dimensions.map((d) =>
          d.score !== undefined ? (
            <ScoreRing key={d.id} score={d.score} size={52} label={d.label} />
          ) : (
            <div key={d.id} className="flex flex-col items-center gap-1 px-2">
              <span className="text-lg font-semibold text-ink-faint">—</span>
              <span className="text-[10px] uppercase tracking-wider text-ink-faint">{d.label}</span>
            </div>
          ),
        )}
        <div className="flex flex-col items-center gap-1" title="DataConfidence multiplies the composite (0.5 + 0.5·DC)">
          <span className="tnum text-lg font-semibold text-ink">{r.dataConfidence.toFixed(2)}</span>
          <ConfidenceIndicator dc={r.dataConfidence} />
          <span className="text-[10px] uppercase tracking-wider text-ink-faint">DataConfidence</span>
        </div>
      </div>

      {(r.status !== "ranked" || gatesFirst.length > 0) && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-edge px-4 py-2.5">
          <StatusBadge status={r.status} reason={r.statusReason} />
          {r.statusReason ? <span className="text-[11px] text-ink-faint">{r.statusReason}</span> : null}
          {gatesFirst.map((f, i) => (
            <FlagChip key={`${f.id}-${i}`} flag={f} />
          ))}
        </div>
      )}

      <div className="flex flex-col gap-4 p-4">
        {/* Assistant affordance (R-09): narrated walk-through of this evidence. */}
        {companyName ? (
          <div className="-mb-2 flex justify-end">
            <AskAiButton
              prompt={assistantPrompts.explainScore(companyName, s.thesisName)}
              title="Ask the assistant to walk through this score's factors, gates and missing data"
            >
              Explain this score
            </AskAiButton>
          </div>
        ) : null}
        {/* U2 levels 2–4: dimension → pillar → factor → §7.5 evidence detail. */}
        <EvidenceTree result={r} meta={meta} />
        {r.dealScore !== undefined && r.dealScoreRaw !== undefined ? (
          <div className="tnum border-t border-edge pt-2 text-[11px] text-ink-faint">
            Composite {r.dealScoreRaw.toFixed(1)} × (0.5 + 0.5 × DC {r.dataConfidence.toFixed(2)} ={" "}
            ×{dcMultiplier(r.dataConfidence).toFixed(2)}) = {r.dealScore} — thesis weights AQ{" "}
            {(r.dimensions[0]?.weight ?? 0) * 100}% · CP {(r.dimensions[1]?.weight ?? 0) * 100}% · SO{" "}
            {(r.dimensions[2]?.weight ?? 0) * 100}%
          </div>
        ) : null}
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- AI workspace

interface Doc {
  id: number;
  kind: string;
  content: string;
  provider: string;
  model: string | null;
  createdAt: string;
}

export function AiWorkspace({
  companyId,
  thesisId,
  docs,
}: {
  companyId: number;
  thesisId?: number;
  docs: Doc[];
}) {
  const [tab, setTab] = useState<"dossier" | "letter">("dossier");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const router = useRouter();

  const current = docs.find((d) => d.kind === tab);

  async function generate() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/companies/${companyId}/${tab}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ thesisId }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Generation failed");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Generation failed");
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!current) return;
    await navigator.clipboard.writeText(current.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <Card>
      <div className="flex items-center justify-between border-b border-edge px-4 py-2.5">
        <div className="flex items-center gap-1">
          <button
            onClick={() => setTab("dossier")}
            className={cn(
              "flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors",
              tab === "dossier" ? "bg-accent/10 text-accent" : "text-ink-dim hover:text-ink",
            )}
          >
            <FileText size={13} /> Deep dossier
          </button>
          <button
            onClick={() => setTab("letter")}
            className={cn(
              "flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors",
              tab === "letter" ? "bg-accent/10 text-accent" : "text-ink-dim hover:text-ink",
            )}
          >
            <Mail size={13} /> Owner letter
          </button>
        </div>
        <div className="flex items-center gap-2">
          {current ? (
            <Button variant="ghost" className="px-2 py-1 text-xs" onClick={copy}>
              <Copy size={12} /> {copied ? "Copied" : "Copy"}
            </Button>
          ) : null}
          <Button variant="primary" className="px-2.5 py-1 text-xs" onClick={generate} disabled={busy}>
            {busy ? <Spinner className="size-3" /> : <Sparkles size={12} />}
            {current ? "Regenerate" : "Generate"}
          </Button>
        </div>
      </div>
      {error ? <div className="border-b border-edge px-4 py-2 text-xs text-rose2">{error}</div> : null}
      <div className="max-h-[560px] overflow-y-auto px-5 py-4">
        {busy && !current ? (
          // Progressive state (R-10): typeset skeleton shimmer while the
          // document composes — the busy label stays for reduced-motion users.
          <div className="anim-fade-in py-2">
            <div className="flex items-center gap-2 pb-4 text-sm text-ink-dim">
              <Spinner /> Composing from registry evidence…
            </div>
            <div className="flex flex-col gap-2.5" aria-hidden>
              <div className="shimmer h-4 w-1/3 rounded-sm bg-panel2" />
              <div className="shimmer h-3 w-full rounded-sm bg-panel2" />
              <div className="shimmer h-3 w-11/12 rounded-sm bg-panel2" />
              <div className="shimmer h-3 w-4/5 rounded-sm bg-panel2" />
              <div className="shimmer mt-3 h-4 w-1/4 rounded-sm bg-panel2" />
              <div className="shimmer h-3 w-full rounded-sm bg-panel2" />
              <div className="shimmer h-3 w-2/3 rounded-sm bg-panel2" />
            </div>
          </div>
        ) : current ? (
          <>
            {busy ? (
              <div className="shimmer mb-3 h-1.5 w-full rounded-full bg-panel2" aria-hidden />
            ) : null}
            {tab === "letter" ? (
              <pre className="whitespace-pre-wrap font-sans text-[13px] leading-relaxed text-ink">
                {current.content}
              </pre>
            ) : (
              <div className="doc">
                <ReactMarkdown
                  components={{
                    // Security charter §6.4: a remote image in AI output is a
                    // zero-click exfiltration beacon — never auto-load.
                    img: ({ src, alt }) => (
                      <span className="rounded bg-panel2 px-1.5 py-0.5 text-[11px] text-ink-faint">
                        [image not loaded: {typeof src === "string" ? src : (alt ?? "unknown")}]
                      </span>
                    ),
                    // §6.4: links in AI output show their full target.
                    a: ({ href, children }) => (
                      <a href={href} target="_blank" rel="noopener noreferrer">
                        {children}
                        <span className="text-ink-faint"> ({href})</span>
                      </a>
                    ),
                  }}
                >
                  {current.content}
                </ReactMarkdown>
              </div>
            )}
            <div className="mt-4 border-t border-edge pt-2 text-[11px] text-ink-faint">
              Generated {formatDateTime(current.createdAt)} · {current.model ?? "deterministic analyst"}
            </div>
          </>
        ) : (
          <div className="py-8 text-center text-xs leading-relaxed text-ink-faint">
            {tab === "dossier"
              ? "One click composes an acquisition dossier from the registry evidence: financial picture, succession signals, indicative valuation, risks and next steps."
              : "Draft a respectful, personalized first-touch letter to the owner — GDPR-aware and free of broker-speak."}
          </div>
        )}
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- valuation

export function DealCalculator({
  defaultProfit,
  defaultMultiple,
  isEstimate,
}: {
  defaultProfit: number;
  defaultMultiple: number;
  isEstimate: boolean;
}) {
  const [profit, setProfit] = useState(Math.round(defaultProfit));
  const [multiple, setMultiple] = useState(defaultMultiple);
  const [bankPct, setBankPct] = useState(DEFAULT_DEAL_ASSUMPTIONS.bankDebtPct * 100);
  const [notePct, setNotePct] = useState(DEFAULT_DEAL_ASSUMPTIONS.sellerNotePct * 100);
  const [rate, setRate] = useState(DEFAULT_DEAL_ASSUMPTIONS.bankInterestRate * 100);
  const [growth, setGrowth] = useState(DEFAULT_DEAL_ASSUMPTIONS.profitGrowthRate * 100);

  const deal = useMemo(
    () =>
      computeDeal({
        ...DEFAULT_DEAL_ASSUMPTIONS,
        profit: profit || 0,
        multiple: multiple || 0,
        bankDebtPct: bankPct / 100,
        sellerNotePct: notePct / 100,
        bankInterestRate: rate / 100,
        profitGrowthRate: growth / 100,
      }),
    [profit, multiple, bankPct, notePct, rate, growth],
  );

  // DSCR < 1.3 is an engine warning (ma-domain sanity rule) — warm color earned.
  const dscrWarning = Number.isFinite(deal.dscr) && deal.dscr < 1.3;
  const out: { label: string; value: string; strong?: boolean; warn?: boolean }[] = [
    { label: "Purchase price", value: formatMoney(deal.price) },
    { label: "Equity check", value: formatMoney(deal.equity), strong: true },
    { label: "Bank debt / seller note", value: `${formatMoney(deal.bankDebt)} / ${formatMoney(deal.sellerNote)}` },
    { label: "Year-1 debt service", value: formatMoney(deal.annualDebtService) },
    {
      label: dscrWarning ? "DSCR — below 1.3 safety floor" : "DSCR",
      value: Number.isFinite(deal.dscr) ? `${deal.dscr.toFixed(2)}×` : "∞",
      warn: dscrWarning,
    },
    {
      label: "Cash-on-cash (yr 1)",
      // Percentages carry one decimal (ux charter §4.5).
      value: Number.isFinite(deal.cashOnCashReturn) ? `${(deal.cashOnCashReturn * 100).toFixed(1)}%` : "∞",
    },
    { label: "Equity at exit (5y)", value: formatMoney(deal.equityAtExit) },
    {
      label: "MOIC / IRR",
      value: `${Number.isFinite(deal.moic) ? deal.moic.toFixed(1) : "∞"}× / ${
        deal.irr !== null ? `${(deal.irr * 100).toFixed(1)}%` : "—"
      }`,
      strong: true,
    },
  ];

  return (
    <Card>
      <CardHeader
        title="Deal calculator"
        subtitle={
          isEstimate ? "Pre-filled with the ESTIMATED profit — verify before relying on it" : "Pre-filled from filed accounts"
        }
      />
      <div className="grid grid-cols-2 gap-3 p-4">
        <div>
          <Label>Yearly profit (EUR)</Label>
          <Input type="number" value={profit} onChange={(e) => setProfit(Number(e.target.value))} />
        </div>
        <div>
          <Label>Multiple (×)</Label>
          <Input type="number" step="0.5" value={multiple} onChange={(e) => setMultiple(Number(e.target.value))} />
        </div>
        <div>
          <Label>Bank debt %</Label>
          <Input type="number" value={bankPct} onChange={(e) => setBankPct(Number(e.target.value))} />
        </div>
        <div>
          <Label>Seller note %</Label>
          <Input type="number" value={notePct} onChange={(e) => setNotePct(Number(e.target.value))} />
        </div>
        <div>
          <Label>Interest %</Label>
          <Input type="number" step="0.5" value={rate} onChange={(e) => setRate(Number(e.target.value))} />
        </div>
        <div>
          <Label>Profit growth %</Label>
          <Input type="number" step="0.5" value={growth} onChange={(e) => setGrowth(Number(e.target.value))} />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-x-4 gap-y-2 border-t border-edge px-4 py-3">
        {out.map((o) => (
          <div key={o.label} className="flex items-baseline justify-between gap-2">
            <span className={cn("text-[11px]", o.warn ? "text-gold" : "text-ink-faint")}>{o.label}</span>
            <span
              className={cn(
                "tnum text-xs",
                o.warn ? "font-semibold text-gold" : o.strong ? "font-semibold text-accent" : "text-ink",
              )}
            >
              {o.value}
            </span>
          </div>
        ))}
      </div>
    </Card>
  );
}
