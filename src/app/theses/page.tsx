"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Crosshair, Pencil, Plus, Trash2 } from "lucide-react";
import { Badge, Button, Card, CardHeader, EmptyState, Input, Label, Spinner, cn } from "@/components/ui";
import { AskAiButton } from "@/components/assistant/ask-ai";
import { useConfirm } from "@/components/confirm-dialog";
import { ScanButton } from "@/components/scan-button";
import { INDUSTRY_PACKS } from "@/lib/nace";
import { countryFlag, formatMoney } from "@/lib/format";
import { affectsScoring, type ThesisPayload } from "@/lib/thesis-payload";

interface ThesisRow {
  id: number;
  name: string;
  description: string | null;
  countriesJson: string;
  naceCodesJson: string;
  keywordsJson: string;
  employeesMin: number | null;
  employeesMax: number | null;
  profitMinEur: number | null;
  profitMaxEur: number | null;
  minCompanyAgeYears: number | null;
  ownerAgeMin: number | null;
  maxMultiple: number | null;
  weightsJson: string;
  active: boolean;
  /** Companies scored under this buy-box (drives §1.2 impact confirms). */
  scoreCount: number;
}

const COUNTRIES = [
  { code: "NO", note: "full data: officers + accounts" },
  { code: "FR", note: "full data: officers + accounts" },
  { code: "DE", note: "identity + ownership via GLEIF" },
  { code: "CH", note: "identity + ownership via GLEIF" },
  { code: "AT", note: "identity + ownership via GLEIF" },
  { code: "DK", note: "lookups via CVR" },
];

interface FormState {
  name: string;
  description: string;
  countries: string[];
  packs: string[];
  naceExtra: string;
  keywordsExtra: string;
  employeesMin: string;
  employeesMax: string;
  profitMin: string;
  profitMax: string;
  minAge: string;
  ownerAge: string;
  maxMultiple: string;
  /** DealScore dimension weights (framework §7.1), integer percentages. */
  wAq: number;
  wCp: number;
  wSo: number;
}

const EMPTY_FORM: FormState = {
  name: "",
  description: "",
  countries: ["NO", "FR", "DE"],
  packs: [],
  naceExtra: "",
  keywordsExtra: "",
  employeesMin: "10",
  employeesMax: "250",
  profitMin: "0.3",
  profitMax: "10",
  minAge: "10",
  ownerAge: "55",
  maxMultiple: "5",
  wAq: 40,
  wCp: 30,
  wSo: 30,
};

function rowToForm(t: ThesisRow): FormState {
  const nace = JSON.parse(t.naceCodesJson) as string[];
  const keywords = JSON.parse(t.keywordsJson) as string[];
  const packs = INDUSTRY_PACKS.filter((p) => p.naceCodes.every((c) => nace.includes(c))).map((p) => p.id);
  const packNace = new Set(INDUSTRY_PACKS.filter((p) => packs.includes(p.id)).flatMap((p) => p.naceCodes));
  const packKw = new Set(INDUSTRY_PACKS.filter((p) => packs.includes(p.id)).flatMap((p) => p.keywords));
  // Pre-migration rows may still carry the old weight shape; fall back to §7.1 defaults.
  const weights = JSON.parse(t.weightsJson) as Partial<{ aq: number; cp: number; so: number }>;
  const hasNew = typeof weights.aq === "number" && typeof weights.cp === "number" && typeof weights.so === "number";
  return {
    name: t.name,
    description: t.description ?? "",
    countries: JSON.parse(t.countriesJson) as string[],
    packs,
    naceExtra: nace.filter((c) => !packNace.has(c)).join(", "),
    keywordsExtra: keywords.filter((k) => !packKw.has(k)).join(", "),
    employeesMin: t.employeesMin?.toString() ?? "",
    employeesMax: t.employeesMax?.toString() ?? "",
    profitMin: t.profitMinEur !== null ? (t.profitMinEur / 1e6).toString() : "",
    profitMax: t.profitMaxEur !== null ? (t.profitMaxEur / 1e6).toString() : "",
    minAge: t.minCompanyAgeYears?.toString() ?? "",
    ownerAge: t.ownerAgeMin?.toString() ?? "",
    maxMultiple: t.maxMultiple?.toString() ?? "",
    wAq: hasNew ? Math.round((weights.aq as number) * 100) : 40,
    wCp: hasNew ? Math.round((weights.cp as number) * 100) : 30,
    wSo: hasNew ? Math.round((weights.so as number) * 100) : 30,
  };
}

function formToPayload(f: FormState): ThesisPayload {
  const packNace = INDUSTRY_PACKS.filter((p) => f.packs.includes(p.id)).flatMap((p) => p.naceCodes);
  const packKw = INDUSTRY_PACKS.filter((p) => f.packs.includes(p.id)).flatMap((p) => p.keywords);
  const extraNace = f.naceExtra.split(",").map((s) => s.trim()).filter(Boolean);
  const extraKw = f.keywordsExtra.split(",").map((s) => s.trim()).filter(Boolean);
  const num = (s: string) => (s.trim() === "" ? null : Number(s));
  const wTotal = f.wAq + f.wCp + f.wSo || 1;
  return {
    name: f.name,
    description: f.description || undefined,
    countries: f.countries,
    naceCodes: [...new Set([...packNace, ...extraNace])],
    keywords: [...new Set([...packKw, ...extraKw])],
    employeesMin: num(f.employeesMin),
    employeesMax: num(f.employeesMax),
    profitMinEur: f.profitMin.trim() === "" ? null : Number(f.profitMin) * 1e6,
    profitMaxEur: f.profitMax.trim() === "" ? null : Number(f.profitMax) * 1e6,
    minCompanyAgeYears: num(f.minAge),
    ownerAgeMin: num(f.ownerAge),
    maxMultiple: num(f.maxMultiple),
    weights: { aq: f.wAq / wTotal, cp: f.wCp / wTotal, so: f.wSo / wTotal },
  };
}

function ThesesInner() {
  const params = useSearchParams();
  const [theses, setTheses] = useState<ThesisRow[]>([]);
  const [loading, setLoading] = useState(true);
  // ?new=1 comes from the command palette's "New buy-box" action (R-01).
  const [editing, setEditing] = useState<number | "new" | null>(() =>
    params.get("from") || params.get("new") ? "new" : null,
  );
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  /** Payload snapshot at edit start — detects §1.2 gate/weight changes. */
  const [baseline, setBaseline] = useState<ThesisPayload | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { confirm, confirmDialog } = useConfirm();

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/theses");
      const data = (await res.json()) as { theses: ThesisRow[] };
      setTheses(data.theses);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    const from = params.get("from");
    if (from) {
      fetch("/api/analyst", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: from }),
      })
        .then((r) => r.json())
        .then(
          (d: {
            parsed?: {
              countries?: string[];
              naceCodes?: string[];
              keywords?: string[];
              profitMinEur?: number;
              profitMaxEur?: number;
              employeesMin?: number;
              employeesMax?: number;
              ownerAgeMin?: number;
            };
          }) => {
            const p = d.parsed;
            if (!p) return;
            setForm((f) => ({
              ...f,
              name: from.slice(0, 60),
              description: `From analyst query: "${from}"`,
              countries: p.countries?.length ? p.countries : f.countries,
              naceExtra: (p.naceCodes ?? []).join(", "),
              keywordsExtra: (p.keywords ?? []).join(", "),
              profitMin: p.profitMinEur !== undefined ? (p.profitMinEur / 1e6).toString() : f.profitMin,
              profitMax: p.profitMaxEur !== undefined ? (p.profitMaxEur / 1e6).toString() : f.profitMax,
              employeesMin: p.employeesMin?.toString() ?? f.employeesMin,
              employeesMax: p.employeesMax?.toString() ?? f.employeesMax,
              ownerAge: p.ownerAgeMin?.toString() ?? f.ownerAge,
            }));
          },
        )
        .catch(() => {});
    }
  }, [params]);

  async function save() {
    if (!form.name.trim()) {
      setError("Give the buy-box a name");
      return;
    }
    const payload = formToPayload(form);
    // §1.2: weight/gate/threshold edits confirm with their re-score impact.
    if (editing !== "new" && baseline && affectsScoring(baseline, payload)) {
      const row = theses.find((t) => t.id === editing);
      const n = row?.scoreCount ?? 0;
      const res = await confirm({
        title: `Apply gate/weight changes to “${form.name.trim()}”?`,
        body: (
          <>
            This edit changes scoring inputs (gates, thresholds or dimension weights).{" "}
            {n > 0 ? (
              <>
                <strong className="tnum text-ink">{n}</strong>{" "}
                {n === 1 ? "company" : "companies"} scored under this buy-box re-score on the
                next scan — scores can shift, disqualify or re-qualify.
              </>
            ) : (
              <>No companies are scored under this buy-box yet, so nothing re-scores today.</>
            )}
          </>
        ),
        actionLabel: n > 0 ? `Save & re-score ${n}` : "Save changes",
      });
      if (!res.confirmed) return;
    }
    setSaving(true);
    setError(null);
    try {
      const res =
        editing === "new"
          ? await fetch("/api/theses", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(payload),
            })
          : await fetch(`/api/theses/${editing}`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(payload),
            });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Save failed");
      setEditing(null);
      setForm(EMPTY_FORM);
      setBaseline(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  }

  /** Deletes confirm per §1.2 with the full consequence spelled out. */
  async function remove(t: ThesisRow) {
    const res = await confirm({
      title: `Delete buy-box “${t.name}”`,
      body: (
        <>
          Deletes this buy-box and{" "}
          {t.scoreCount > 0 ? (
            <>
              the stored scores of{" "}
              <strong className="tnum text-ink">{t.scoreCount}</strong>{" "}
              {t.scoreCount === 1 ? "company" : "companies"} computed under it
            </>
          ) : (
            <>its configuration</>
          )}
          . Ingested company data stays; pipeline deals lose their buy-box link but keep their
          cards.
        </>
      ),
      actionLabel: "Delete buy-box",
      tone: "danger",
    });
    if (!res.confirmed) return;
    await fetch(`/api/theses/${t.id}`, { method: "DELETE" });
    await load();
  }

  async function toggleActive(t: ThesisRow) {
    await fetch(`/api/theses/${t.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active: !t.active }),
    });
    await load();
  }

  return (
    <div className="mx-auto max-w-5xl">
      <div className="flex items-end justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Buy-Boxes</h1>
          <p className="mt-0.5 text-sm text-ink-dim">
            Each buy-box is a reusable acquisition thesis: geography, industry, size, profit band and succession
            profile. Scans and scores run per buy-box.
          </p>
        </div>
        <Button
          variant="primary"
          onClick={() => {
            setEditing("new");
            setForm(EMPTY_FORM);
            setBaseline(null);
          }}
        >
          <Plus size={14} /> New buy-box
        </Button>
      </div>

      {editing !== null ? (
        <Card className="mt-4">
          <CardHeader
            title={editing === "new" ? "New buy-box" : "Edit buy-box"}
            subtitle="Everything is optional except the name — looser boxes cast wider nets"
          />
          <div className="grid gap-4 p-4 md:grid-cols-2">
            <div className="md:col-span-2">
              <Label>Name</Label>
              <Input
                value={form.name}
                placeholder='e.g. "DACH industrial services, €1–5M profit, owner 60+"'
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </div>
            <div className="md:col-span-2">
              <Label>Description</Label>
              <Input
                value={form.description}
                placeholder="Optional note about the thesis"
                onChange={(e) => setForm({ ...form, description: e.target.value })}
              />
            </div>

            <div className="md:col-span-2">
              <Label>Countries (live registry coverage)</Label>
              <div className="flex flex-wrap gap-2">
                {COUNTRIES.map((c) => {
                  const on = form.countries.includes(c.code);
                  return (
                    <button
                      key={c.code}
                      type="button"
                      title={c.note}
                      onClick={() =>
                        setForm({
                          ...form,
                          countries: on
                            ? form.countries.filter((x) => x !== c.code)
                            : [...form.countries, c.code],
                        })
                      }
                      className={cn(
                        "rounded-lg border px-3 py-1.5 text-sm transition-colors",
                        on
                          ? "border-accent/40 bg-accent/10 text-accent"
                          : "border-edge2 text-ink-dim hover:text-ink",
                      )}
                    >
                      {countryFlag(c.code)} {c.code}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="md:col-span-2">
              <Label>Industry packs</Label>
              <div className="flex flex-wrap gap-2">
                {INDUSTRY_PACKS.map((p) => {
                  const on = form.packs.includes(p.id);
                  return (
                    <button
                      key={p.id}
                      type="button"
                      title={`NACE ${p.naceCodes.join(", ")}`}
                      onClick={() =>
                        setForm({
                          ...form,
                          packs: on ? form.packs.filter((x) => x !== p.id) : [...form.packs, p.id],
                        })
                      }
                      className={cn(
                        "rounded-lg border px-2.5 py-1 text-xs transition-colors",
                        on
                          ? "border-sky2/40 bg-sky2/10 text-sky2"
                          : "border-edge2 text-ink-dim hover:text-ink",
                      )}
                    >
                      {p.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <Label>Extra NACE prefixes (comma-separated)</Label>
              <Input
                value={form.naceExtra}
                placeholder="43.22, 25.6"
                onChange={(e) => setForm({ ...form, naceExtra: e.target.value })}
              />
            </div>
            <div>
              <Label>Extra keywords (comma-separated)</Label>
              <Input
                value={form.keywordsExtra}
                placeholder="heizung, plomberie, machining"
                onChange={(e) => setForm({ ...form, keywordsExtra: e.target.value })}
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Employees min</Label>
                <Input type="number" value={form.employeesMin} onChange={(e) => setForm({ ...form, employeesMin: e.target.value })} />
              </div>
              <div>
                <Label>Employees max</Label>
                <Input type="number" value={form.employeesMax} onChange={(e) => setForm({ ...form, employeesMax: e.target.value })} />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Profit min (€M)</Label>
                <Input type="number" step="0.1" value={form.profitMin} onChange={(e) => setForm({ ...form, profitMin: e.target.value })} />
              </div>
              <div>
                <Label>Profit max (€M)</Label>
                <Input type="number" step="0.1" value={form.profitMax} onChange={(e) => setForm({ ...form, profitMax: e.target.value })} />
              </div>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <Label>Min company age</Label>
                <Input type="number" value={form.minAge} onChange={(e) => setForm({ ...form, minAge: e.target.value })} />
              </div>
              <div>
                <Label>Owner age ≥</Label>
                <Input type="number" value={form.ownerAge} onChange={(e) => setForm({ ...form, ownerAge: e.target.value })} />
              </div>
              <div>
                <Label>Max multiple ×</Label>
                <Input type="number" step="0.5" value={form.maxMultiple} onChange={(e) => setForm({ ...form, maxMultiple: e.target.value })} />
              </div>
            </div>

            <div>
              <Label>
                Dimension weights — quality {form.wAq} / close probability {form.wCp} / stand-out {form.wSo}
              </Label>
              <div className="flex flex-col gap-1.5">
                {/* Cool tones only — warm band is reserved for risk (§4.4).
                    DataConfidence is not a weight: it multiplies the composite. */}
                <input type="range" min={0} max={100} value={form.wAq} onChange={(e) => setForm({ ...form, wAq: Number(e.target.value) })} className="accent-tier-a" aria-label="Acquisition quality weight" />
                <input type="range" min={0} max={100} value={form.wCp} onChange={(e) => setForm({ ...form, wCp: Number(e.target.value) })} className="accent-tier-b" aria-label="Close probability weight" />
                <input type="range" min={0} max={100} value={form.wSo} onChange={(e) => setForm({ ...form, wSo: Number(e.target.value) })} className="accent-tier-c" aria-label="Stand-out quality weight" />
              </div>
              <p className="mt-1 text-[11px] text-ink-faint">
                Weights are normalized on save. Data confidence is not a weight — it qualifies the final score.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3 border-t border-edge px-4 py-3">
            <Button variant="primary" onClick={save} disabled={saving}>
              {saving ? <Spinner className="size-3.5" /> : null}
              {editing === "new" ? "Create buy-box" : "Save changes"}
            </Button>
            <Button variant="ghost" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            {error ? <span className="text-xs text-rose2">{error}</span> : null}
          </div>
        </Card>
      ) : null}

      <div className="mt-4 flex flex-col gap-3">
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-sm text-ink-dim">
            <Spinner /> Loading…
          </div>
        ) : theses.length === 0 && editing === null ? (
          <EmptyState
            icon={<Crosshair size={28} />}
            title="No buy-boxes yet"
            body="A buy-box captures what you want to acquire. Create one and scan the live registries."
            action={
              <div className="flex flex-col items-center gap-1.5">
                <Button variant="primary" onClick={() => setEditing("new")}>
                  <Plus size={14} /> New buy-box
                </Button>
                <AskAiButton prompt="Which industries, countries and company profiles dominate my current universe? Suggest parameters for a first buy-box.">
                  Ask the assistant what to target first
                </AskAiButton>
              </div>
            }
          />
        ) : (
          theses.map((t) => {
            const countries = JSON.parse(t.countriesJson) as string[];
            const nace = JSON.parse(t.naceCodesJson) as string[];
            return (
              <Card key={t.id} className={cn("p-4", !t.active && "opacity-55")}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold">{t.name}</span>
                      {!t.active ? <Badge tone="neutral">paused</Badge> : null}
                    </div>
                    {t.description ? (
                      <div className="mt-0.5 text-xs text-ink-dim">{t.description}</div>
                    ) : null}
                    <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
                      <Badge tone="sky">{countries.map(countryFlag).join(" ")}</Badge>
                      {nace.length > 0 ? <Badge tone="neutral">NACE {nace.slice(0, 4).join(", ")}{nace.length > 4 ? "…" : ""}</Badge> : null}
                      {t.employeesMin !== null || t.employeesMax !== null ? (
                        <Badge tone="neutral">
                          {t.employeesMin ?? 0}–{t.employeesMax ?? "∞"} staff
                        </Badge>
                      ) : null}
                      {t.profitMinEur !== null || t.profitMaxEur !== null ? (
                        <Badge tone="neutral">
                          profit {t.profitMinEur !== null ? formatMoney(t.profitMinEur) : "0"}–
                          {t.profitMaxEur !== null ? formatMoney(t.profitMaxEur) : "∞"}
                        </Badge>
                      ) : null}
                      {t.ownerAgeMin !== null ? <Badge tone="sky">owner {t.ownerAgeMin}+</Badge> : null}
                      {t.maxMultiple !== null ? <Badge tone="neutral">≤ {t.maxMultiple}× profit</Badge> : null}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <ScanButton thesisId={t.id} variant="outline" label="Scan" />
                    <Button
                      variant="ghost"
                      className="px-2"
                      title="Edit"
                      onClick={() => {
                        const f = rowToForm(t);
                        setEditing(t.id);
                        setForm(f);
                        setBaseline(formToPayload(f));
                        window.scrollTo({ top: 0, behavior: "smooth" });
                      }}
                    >
                      <Pencil size={14} />
                    </Button>
                    <Button variant="ghost" className="px-2" title={t.active ? "Pause" : "Activate"} onClick={() => toggleActive(t)}>
                      {t.active ? "⏸" : "▶"}
                    </Button>
                    <Button
                      variant="ghost"
                      className="px-2 text-rose2"
                      title="Delete"
                      aria-label={`Delete buy-box ${t.name}`}
                      onClick={() => void remove(t)}
                    >
                      <Trash2 size={14} />
                    </Button>
                  </div>
                </div>
              </Card>
            );
          })
        )}
      </div>

      {confirmDialog}
    </div>
  );
}

export default function ThesesPage() {
  return (
    <Suspense>
      <ThesesInner />
    </Suspense>
  );
}
