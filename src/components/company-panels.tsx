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
import { MiniBar, ScoreRing } from "./score";
import { computeDeal, DEFAULT_DEAL_ASSUMPTIONS } from "@/lib/valuation";
import { formatMoney, formatDateTime } from "@/lib/format";
import type { ScoreSignal } from "@/lib/types";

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
  fit: number;
  sellability: number;
  confidence: number;
  composite: number;
  signals: ScoreSignal[];
  computedAt: string;
}

const GROUP_LABELS: Record<string, string> = {
  fit: "Buy-box fit",
  sellability: "Likelihood to sell",
  confidence: "Data confidence",
};

export function ScorePanel({ scores }: { scores: ScoreRowProps[] }) {
  const [selected, setSelected] = useState(0);
  if (scores.length === 0) {
    return (
      <Card>
        <CardHeader title="Scores" subtitle="Run a scan from a buy-box to score this company" />
      </Card>
    );
  }
  const s = scores[Math.min(selected, scores.length - 1)];
  const groups: ("fit" | "sellability" | "confidence")[] = ["fit", "sellability", "confidence"];

  return (
    <Card>
      <CardHeader
        title="Deal score"
        subtitle={`Computed ${formatDateTime(s.computedAt)}`}
        action={
          scores.length > 1 ? (
            <Select value={selected} onChange={(e) => setSelected(Number(e.target.value))}>
              {scores.map((row, i) => (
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
      <div className="flex items-center justify-around gap-2 border-b border-edge px-4 py-4">
        <ScoreRing score={s.composite} size={64} label="Composite" />
        <ScoreRing score={s.fit} size={52} label="Fit" />
        <ScoreRing score={s.sellability} size={52} label="Sellability" />
        <ScoreRing score={s.confidence} size={52} label="Confidence" />
      </div>
      <div className="flex flex-col gap-4 p-4">
        {groups.map((g) => {
          const signals = s.signals.filter((x) => x.group === g);
          if (signals.length === 0) return null;
          return (
            <div key={g}>
              <div className="mb-2 text-[11px] font-semibold uppercase tracking-widest text-ink-faint">
                {GROUP_LABELS[g]}
              </div>
              <ul className="flex flex-col gap-2">
                {signals
                  .sort((a, b) => b.weight - a.weight)
                  .map((sig) => (
                    <li key={sig.key} className="grid grid-cols-[130px_56px_1fr] items-center gap-3">
                      <span className="truncate text-xs text-ink-dim" title={sig.label}>
                        {sig.label}
                        {sig.estimated ? <span className="text-gold"> ~</span> : null}
                      </span>
                      <MiniBar value={sig.score} />
                      <span className="truncate text-xs text-ink-faint" title={sig.evidence}>
                        {sig.evidence}
                      </span>
                    </li>
                  ))}
              </ul>
            </div>
          );
        })}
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
          <div className="flex items-center gap-2 py-10 text-sm text-ink-dim">
            <Spinner /> Composing from registry evidence…
          </div>
        ) : current ? (
          <>
            {tab === "letter" ? (
              <pre className="whitespace-pre-wrap font-sans text-[13px] leading-relaxed text-ink">
                {current.content}
              </pre>
            ) : (
              <div className="doc">
                <ReactMarkdown>{current.content}</ReactMarkdown>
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

  const out = [
    { label: "Purchase price", value: formatMoney(deal.price) },
    { label: "Equity check", value: formatMoney(deal.equity), strong: true },
    { label: "Bank debt / seller note", value: `${formatMoney(deal.bankDebt)} / ${formatMoney(deal.sellerNote)}` },
    { label: "Year-1 debt service", value: formatMoney(deal.annualDebtService) },
    { label: "DSCR", value: Number.isFinite(deal.dscr) ? `${deal.dscr.toFixed(2)}×` : "∞" },
    {
      label: "Cash-on-cash (yr 1)",
      value: Number.isFinite(deal.cashOnCashReturn) ? `${(deal.cashOnCashReturn * 100).toFixed(0)}%` : "∞",
    },
    { label: "Equity at exit (5y)", value: formatMoney(deal.equityAtExit) },
    {
      label: "MOIC / IRR",
      value: `${Number.isFinite(deal.moic) ? deal.moic.toFixed(1) : "∞"}× / ${
        deal.irr !== null ? `${(deal.irr * 100).toFixed(0)}%` : "n/a"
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
            <span className="text-[11px] text-ink-faint">{o.label}</span>
            <span className={cn("tnum text-xs", o.strong ? "font-semibold text-accent" : "text-ink")}>{o.value}</span>
          </div>
        ))}
      </div>
    </Card>
  );
}
