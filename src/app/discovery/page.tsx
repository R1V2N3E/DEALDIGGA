"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ExternalLink, Plus, Search, Sparkles } from "lucide-react";
import { Badge, Button, Card, Input, Select, Spinner, EmptyState } from "@/components/ui";
import { ScorePill } from "@/components/score";
import { ScanButton } from "@/components/scan-button";
import { countryFlag, formatMoney } from "@/lib/format";

interface CompanyItem {
  id: number;
  registryKey: string;
  name: string;
  country: string;
  city: string | null;
  industryCode: string | null;
  industryLabel: string | null;
  employeesCount: number | null;
  employeesMin: number | null;
  employeesMax: number | null;
  website: string | null;
  score?: { fit: number; sellability: number; confidence: number; composite: number };
  profitEur?: number;
  profitYear?: number;
  pipelineStage?: string;
}

interface Thesis {
  id: number;
  name: string;
  active: boolean;
}

interface ParsedQuery {
  countries?: string[];
  naceCodes?: string[];
  keywords?: string[];
  profitMinEur?: number;
  employeesMin?: number;
  employeesMax?: number;
  ownerAgeMin?: number;
  interpretation: string;
}

function employeesText(c: CompanyItem): string {
  if (c.employeesCount !== null) return String(c.employeesCount);
  if (c.employeesMin !== null && c.employeesMax !== null) return `${c.employeesMin}–${c.employeesMax}`;
  return "—";
}

function DiscoveryInner() {
  const params = useSearchParams();
  const router = useRouter();
  const [theses, setTheses] = useState<Thesis[]>([]);
  const [thesisId, setThesisId] = useState<string>(params.get("thesisId") ?? "");
  const [q, setQ] = useState("");
  const [country, setCountry] = useState("");
  const [minScore, setMinScore] = useState("");
  const [sort, setSort] = useState("composite");
  const [items, setItems] = useState<CompanyItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [asking, setAsking] = useState(false);
  const [question, setQuestion] = useState("");
  const [interpretation, setInterpretation] = useState<string | null>(null);
  const [addingId, setAddingId] = useState<number | null>(null);

  useEffect(() => {
    fetch("/api/theses")
      .then((r) => r.json())
      .then((d: { theses: Thesis[] }) => setTheses(d.theses))
      .catch(() => {});
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    const sp = new URLSearchParams();
    if (thesisId) sp.set("thesisId", thesisId);
    if (q) sp.set("q", q);
    if (country) sp.set("country", country);
    if (minScore) sp.set("minScore", minScore);
    sp.set("sort", sort);
    sp.set("limit", "150");
    try {
      const res = await fetch(`/api/companies?${sp.toString()}`);
      const data = (await res.json()) as { items: CompanyItem[]; total: number };
      setItems(data.items);
      setTotal(data.total);
    } finally {
      setLoading(false);
    }
  }, [thesisId, q, country, minScore, sort]);

  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);

  const countries = useMemo(() => [...new Set(items.map((i) => i.country))].sort(), [items]);

  async function askAnalyst() {
    if (!question.trim()) return;
    setAsking(true);
    setInterpretation(null);
    try {
      const res = await fetch("/api/analyst", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question }),
      });
      const data = (await res.json()) as { parsed?: ParsedQuery };
      if (data.parsed) {
        setInterpretation(data.parsed.interpretation);
        if (data.parsed.countries?.length === 1) setCountry(data.parsed.countries[0]);
        else setCountry("");
        if (data.parsed.keywords?.length) setQ(data.parsed.keywords[0]);
        setSort("composite");
      }
    } finally {
      setAsking(false);
    }
  }

  async function addToPipeline(companyId: number) {
    setAddingId(companyId);
    try {
      await fetch("/api/pipeline", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ companyId, thesisId: thesisId ? Number(thesisId) : undefined }),
      });
      await load();
    } finally {
      setAddingId(null);
    }
  }

  return (
    <div className="mx-auto max-w-7xl">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Discovery</h1>
          <p className="mt-0.5 text-sm text-ink-dim">
            {total} companies in your universe · scores update on every scan
          </p>
        </div>
        {thesisId ? <ScanButton thesisId={Number(thesisId)} /> : null}
      </div>

      <Card className="mt-4 p-3">
        <div className="flex items-center gap-2">
          <Sparkles size={15} className="shrink-0 text-accent" />
          <Input
            placeholder='Ask the analyst: "plumbing companies in Norway, profit over 500k, owner 60+"'
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && askAnalyst()}
          />
          <Button variant="primary" onClick={askAnalyst} disabled={asking}>
            {asking ? <Spinner className="size-3.5" /> : "Ask"}
          </Button>
        </div>
        {interpretation ? (
          <div className="mt-2 flex items-center gap-2 text-xs text-ink-dim">
            <Badge tone="green">AI</Badge>
            {interpretation}
            <button
              className="text-sky2 hover:underline"
              onClick={() => router.push(`/theses?from=${encodeURIComponent(question)}`)}
            >
              Save as buy-box →
            </button>
          </div>
        ) : null}
      </Card>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <div className="relative">
          <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-faint" />
          <Input className="w-56 pl-8" placeholder="Filter by name…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <Select value={thesisId} onChange={(e) => setThesisId(e.target.value)}>
          <option value="">Best score (any buy-box)</option>
          {theses.map((t) => (
            <option key={t.id} value={t.id}>
              Buy-box: {t.name}
            </option>
          ))}
        </Select>
        <Select value={country} onChange={(e) => setCountry(e.target.value)}>
          <option value="">All countries</option>
          {countries.map((c) => (
            <option key={c} value={c}>
              {countryFlag(c)} {c}
            </option>
          ))}
        </Select>
        <Select value={minScore} onChange={(e) => setMinScore(e.target.value)}>
          <option value="">Any score</option>
          <option value="80">Score ≥ 80</option>
          <option value="70">Score ≥ 70</option>
          <option value="60">Score ≥ 60</option>
        </Select>
        <Select value={sort} onChange={(e) => setSort(e.target.value)}>
          <option value="composite">Sort: Deal score</option>
          <option value="sellability">Sort: Sellability</option>
          <option value="fit">Sort: Fit</option>
          <option value="confidence">Sort: Confidence</option>
          <option value="employees">Sort: Team size</option>
          <option value="name">Sort: Name</option>
          <option value="recent">Sort: Recently synced</option>
        </Select>
      </div>

      <Card className="mt-3 overflow-hidden">
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-16 text-sm text-ink-dim">
            <Spinner /> Loading universe…
          </div>
        ) : items.length === 0 ? (
          <div className="p-6">
            <EmptyState
              title="No companies match"
              body="Loosen the filters, or run a scan from a buy-box to pull fresh registry data."
              action={
                thesisId ? <ScanButton thesisId={Number(thesisId)} variant="primary" /> : (
                  <Link href="/theses" className="text-xs text-accent hover:underline">
                    Create a buy-box →
                  </Link>
                )
              }
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-edge text-left text-[11px] uppercase tracking-wider text-ink-faint">
                  <th className="px-4 py-2.5 font-medium">Company</th>
                  <th className="px-3 py-2.5 font-medium">Industry</th>
                  <th className="px-3 py-2.5 text-right font-medium">Team</th>
                  <th className="px-3 py-2.5 text-right font-medium">Profit (EUR)</th>
                  <th className="px-3 py-2.5 text-center font-medium">Fit</th>
                  <th className="px-3 py-2.5 text-center font-medium">Sell</th>
                  <th className="px-3 py-2.5 text-center font-medium">Conf</th>
                  <th className="px-3 py-2.5 text-center font-medium">Score</th>
                  <th className="px-3 py-2.5"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-edge">
                {items.map((c) => (
                  <tr key={c.id} className="group transition-colors hover:bg-panel2/50">
                    <td className="px-4 py-2.5">
                      <Link href={`/companies/${c.id}`} className="flex items-center gap-2.5">
                        <span className="text-base">{countryFlag(c.country)}</span>
                        <span className="min-w-0">
                          <span className="block max-w-64 truncate font-medium group-hover:text-accent">
                            {c.name}
                          </span>
                          <span className="block text-[11px] text-ink-faint">
                            {[c.city, c.registryKey].filter(Boolean).join(" · ")}
                          </span>
                        </span>
                      </Link>
                    </td>
                    <td className="max-w-44 truncate px-3 py-2.5 text-xs text-ink-dim">
                      {c.industryLabel ?? c.industryCode ?? "—"}
                    </td>
                    <td className="tnum px-3 py-2.5 text-right text-xs">{employeesText(c)}</td>
                    <td className="tnum px-3 py-2.5 text-right text-xs">
                      {c.profitEur !== undefined ? (
                        <span title={`Net profit basis, ${c.profitYear}`}>{formatMoney(c.profitEur)}</span>
                      ) : (
                        <span className="text-ink-faint">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-center">
                      <ScorePill score={c.score?.fit} />
                    </td>
                    <td className="px-3 py-2.5 text-center">
                      <ScorePill score={c.score?.sellability} />
                    </td>
                    <td className="px-3 py-2.5 text-center">
                      <ScorePill score={c.score?.confidence} />
                    </td>
                    <td className="px-3 py-2.5 text-center">
                      <ScorePill score={c.score?.composite} />
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        {c.website ? (
                          <a
                            href={/^https?:/.test(c.website) ? c.website : `https://${c.website}`}
                            target="_blank"
                            rel="noreferrer"
                            className="text-ink-faint hover:text-sky2"
                            title="Website"
                          >
                            <ExternalLink size={13} />
                          </a>
                        ) : null}
                        {c.pipelineStage ? (
                          <Badge tone="sky">{c.pipelineStage.replace("_", " ")}</Badge>
                        ) : (
                          <Button
                            variant="ghost"
                            className="px-1.5 py-1 text-xs"
                            title="Add to pipeline"
                            disabled={addingId === c.id}
                            onClick={() => addToPipeline(c.id)}
                          >
                            {addingId === c.id ? <Spinner className="size-3" /> : <Plus size={13} />}
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

export default function DiscoveryPage() {
  return (
    <Suspense>
      <DiscoveryInner />
    </Suspense>
  );
}
