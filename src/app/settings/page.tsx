"use client";

import { useCallback, useEffect, useState } from "react";
import { BookOpen, Cpu, Database, Globe2 } from "lucide-react";
import { Badge, Button, Card, CardHeader, Input, Label, Select, Spinner, cn } from "@/components/ui";
import { countryFlag } from "@/lib/format";

interface AiStatus {
  provider: string;
  label: string;
  live: boolean;
  detail: string;
}

interface SettingsData {
  ai: AiStatus;
  settings: Record<string, string>;
  envKeys: { openai: boolean; anthropic: boolean };
}

interface ConnectorInfo {
  id: string;
  name: string;
  description: string;
  countries: string[];
  capabilities: string[];
  docsUrl: string;
  health: { ok: boolean; detail: string };
}

export default function SettingsPage() {
  const [data, setData] = useState<SettingsData | null>(null);
  const [connectors, setConnectors] = useState<ConnectorInfo[] | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch("/api/settings");
    const d = (await res.json()) as SettingsData;
    setData(d);
    setForm(d.settings);
  }, []);

  useEffect(() => {
    fetch("/api/settings")
      .then((r) => r.json())
      .then((d: SettingsData) => {
        setData(d);
        setForm(d.settings);
      })
      .catch(() => {});
    fetch("/api/connectors")
      .then((r) => r.json())
      .then((d: { connectors: ConnectorInfo[] }) => setConnectors(d.connectors))
      .catch(() => setConnectors([]));
  }, []);

  async function save() {
    setSaving(true);
    setSaved(false);
    try {
      await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      await load();
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-4">
      <div>
        <h1 className="text-xl font-bold tracking-tight">Settings</h1>
        <p className="mt-0.5 text-sm text-ink-dim">AI provider, data sources, and platform status.</p>
      </div>

      <Card>
        <CardHeader
          title={
            <span className="flex items-center gap-2">
              <Cpu size={15} /> AI layer
            </span>
          }
          subtitle={data?.ai.detail ?? "…"}
          action={
            data ? (
              <Badge tone={data.ai.live ? "green" : "amber"}>{data.ai.live ? "live LLM" : "fallback"}</Badge>
            ) : undefined
          }
        />
        <div className="grid gap-4 p-4 md:grid-cols-2">
          <div>
            <Label>Provider preference</Label>
            <Select
              className="w-full"
              value={form.ai_provider ?? "auto"}
              onChange={(e) => setForm({ ...form, ai_provider: e.target.value })}
            >
              <option value="auto">Auto (first available key)</option>
              <option value="openai">OpenAI</option>
              <option value="anthropic">Anthropic</option>
              <option value="fallback">Deterministic fallback only</option>
            </Select>
          </div>
          <div>
            <Label>Your name (used in outreach drafts)</Label>
            <Input
              value={form.sender_name ?? ""}
              placeholder="e.g. Lukas Riedel"
              onChange={(e) => setForm({ ...form, sender_name: e.target.value })}
            />
          </div>
          <div>
            <Label>
              OpenAI API key {data?.envKeys.openai ? <span className="text-accent">(also set via env)</span> : null}
            </Label>
            <Input
              type="password"
              value={form.openai_api_key ?? ""}
              placeholder="sk-…"
              onChange={(e) => setForm({ ...form, openai_api_key: e.target.value })}
            />
          </div>
          <div>
            <Label>OpenAI model</Label>
            <Input
              value={form.openai_model ?? ""}
              placeholder="gpt-4o-mini"
              onChange={(e) => setForm({ ...form, openai_model: e.target.value })}
            />
          </div>
          <div>
            <Label>
              Anthropic API key{" "}
              {data?.envKeys.anthropic ? <span className="text-accent">(also set via env)</span> : null}
            </Label>
            <Input
              type="password"
              value={form.anthropic_api_key ?? ""}
              placeholder="sk-ant-…"
              onChange={(e) => setForm({ ...form, anthropic_api_key: e.target.value })}
            />
          </div>
          <div>
            <Label>Anthropic model</Label>
            <Input
              value={form.anthropic_model ?? ""}
              placeholder="claude-sonnet-4-5"
              onChange={(e) => setForm({ ...form, anthropic_model: e.target.value })}
            />
          </div>
        </div>
        <div className="flex items-center gap-3 border-t border-edge px-4 py-3">
          <Button variant="primary" onClick={save} disabled={saving}>
            {saving ? <Spinner className="size-3.5" /> : null} Save settings
          </Button>
          {saved ? <span className="text-xs text-accent">Saved — AI layer re-resolved.</span> : null}
          <span className="text-[11px] text-ink-faint">
            Keys are stored locally in your SQLite file (gitignored), never committed.
          </span>
        </div>
      </Card>

      <Card>
        <CardHeader
          title={
            <span className="flex items-center gap-2">
              <Globe2 size={15} /> Live data connectors
            </span>
          }
          subtitle="Every record in DealScout traces back to one of these public sources"
        />
        {connectors === null ? (
          <div className="flex items-center gap-2 p-4 text-sm text-ink-dim">
            <Spinner /> Checking connector health…
          </div>
        ) : (
          <ul className="divide-y divide-edge">
            {connectors.map((c) => (
              <li key={c.id} className="flex items-start gap-3 px-4 py-3">
                <span
                  className={cn(
                    "mt-1 size-2 shrink-0 rounded-full",
                    c.health.ok ? "bg-accent shadow-[0_0_6px_#34d399]" : "bg-rose2",
                  )}
                  title={c.health.detail}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium">{c.name}</span>
                    <span className="text-xs text-ink-faint">{c.countries.slice(0, 8).map(countryFlag).join(" ")}</span>
                  </div>
                  <div className="mt-0.5 text-xs leading-relaxed text-ink-dim">{c.description}</div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    {c.capabilities.map((cap) => (
                      <Badge key={cap} tone="neutral">
                        {cap}
                      </Badge>
                    ))}
                    <a
                      href={c.docsUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="ml-1 inline-flex items-center gap-1 text-[11px] text-sky2 hover:underline"
                    >
                      <BookOpen size={11} /> docs
                    </a>
                  </div>
                </div>
                <Badge tone={c.health.ok ? "green" : "rose"}>{c.health.ok ? "online" : "offline"}</Badge>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card>
        <CardHeader
          title={
            <span className="flex items-center gap-2">
              <Database size={15} /> Data & fair use
            </span>
          }
        />
        <div className="flex flex-col gap-2 p-4 text-xs leading-relaxed text-ink-dim">
          <p>
            All company data comes from official public registries and open databases at scan time — nothing is
            seeded or fabricated. Registry calls are throttled, cached and sent with an identifying User-Agent.
          </p>
          <p>
            Financial figures are converted to EUR with approximate static rates for comparability; original
            currency values are preserved per filing. Estimated figures are always labelled.
          </p>
          <p>
            Outreach: prefer postal letters to the registered company address for a first touch. If emailing,
            identify your data source (public registry) and honour opt-outs — see the compliance note on every
            generated letter.
          </p>
        </div>
      </Card>
    </div>
  );
}
