"use client";

import { useCallback, useEffect, useState } from "react";
import { BookOpen, Cpu, Database, Globe2, Moon, Sun } from "lucide-react";
import { Badge, Button, Card, CardHeader, Input, Label, Select, Spinner, cn } from "@/components/ui";
import { useConfirm } from "@/components/confirm-dialog";
import { countryFlag } from "@/lib/format";
import { setTheme, type Theme } from "@/lib/theme";
import { useAppliedTheme } from "@/components/theme-sync";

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
  // Applied theme, live from <html data-theme> (settings/palette/KV-sync
  // all funnel through it) — the Appearance control never holds a copy.
  const theme = useAppliedTheme();
  const [themeNote, setThemeNote] = useState<"saved" | "local-only" | null>(null);
  const { confirm, confirmDialog } = useConfirm();

  const applySettings = useCallback((d: SettingsData) => {
    setData(d);
    // The theme is owned by the Appearance control (applies immediately),
    // never by the form's Save — keep it out of the form payload.
    const formSettings = { ...d.settings };
    delete formSettings.theme;
    setForm(formSettings);
  }, []);

  const load = useCallback(async () => {
    const res = await fetch("/api/settings");
    const d = (await res.json()) as SettingsData;
    applySettings(d);
  }, [applySettings]);

  useEffect(() => {
    fetch("/api/settings")
      .then((r) => r.json())
      .then((d: SettingsData) => applySettings(d))
      .catch(() => {});
    fetch("/api/connectors")
      .then((r) => r.json())
      .then((d: { connectors: ConnectorInfo[] }) => setConnectors(d.connectors))
      .catch(() => setConnectors([]));
  }, [applySettings]);

  // Applies instantly (trivially reversible); persistence reported honestly.
  async function pickTheme(next: Theme) {
    if (next === theme) return;
    setThemeNote(null);
    const persisted = await setTheme(next);
    setThemeNote(persisted ? "saved" : "local-only");
  }

  async function save() {
    // §1.2-class guard: widening data egress (security charter §6.3) is
    // consequential — confirm before enabling, never on disabling.
    const wasOn = (data?.settings.ai_send_confidential ?? "false") === "true";
    if (!wasOn && form.ai_send_confidential === "true") {
      const res = await confirm({
        title: "Send confidential data to external LLMs?",
        body: (
          <>
            Buy-box parameters — your financial thresholds, target criteria and succession
            profile — will be included in prompts sent to your configured external provider.
            Company registry data is public either way. The change is audit-logged; the local
            deterministic fallback is unaffected. You can switch this off again at any time.
          </>
        ),
        actionLabel: "Enable external egress",
      });
      if (!res.confirmed) return;
    }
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
              <Badge tone={data.ai.live ? "green" : "neutral"}>{data.ai.live ? "live LLM" : "fallback"}</Badge>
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
          <div className="md:col-span-2">
            <label className="flex items-start gap-2 text-xs text-ink-dim">
              <input
                type="checkbox"
                className="mt-0.5 accent-accent"
                checked={form.ai_send_confidential === "true"}
                onChange={(e) =>
                  setForm({ ...form, ai_send_confidential: e.target.checked ? "true" : "false" })
                }
              />
              <span>
                <span className="font-medium text-ink">Send confidential data to external LLMs</span> — include
                buy-box/thesis parameters in prompts to your configured provider. Off by default; toggling is
                audit-logged. The local deterministic fallback always uses everything.
              </span>
            </label>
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
                    c.health.ok ? "bg-positive" : "bg-rose2",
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
                      rel="noopener noreferrer"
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
              <Sun size={15} /> Appearance
            </span>
          }
          subtitle="Dark is the default; your choice persists across sessions (ux charter §4.1)"
        />
        <div className="flex flex-wrap items-center gap-3 p-4">
          <div
            role="group"
            aria-label="Theme"
            className="inline-flex rounded-md border border-edge2 bg-panel2/40 p-0.5"
          >
            {(
              [
                { value: "dark", label: "Dark", icon: Moon },
                { value: "light", label: "Light", icon: Sun },
              ] as const
            ).map(({ value, label, icon: Icon }) => (
              <button
                key={value}
                type="button"
                aria-pressed={theme === value}
                onClick={() => pickTheme(value)}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1.5 rounded-sm px-3 py-1 text-sm outline-offset-2 focus-visible:outline focus-visible:outline-accent",
                  theme === value
                    ? "bg-panel text-ink shadow-pop"
                    : "text-ink-dim hover:text-ink",
                )}
              >
                <Icon size={13} aria-hidden /> {label}
              </button>
            ))}
          </div>
          {themeNote === "saved" ? (
            <span className="text-xs text-accent">Saved.</span>
          ) : themeNote === "local-only" ? (
            // Persistence failure is an error state — red per §4.4.
            <span className="text-xs text-flag-gate">
              Applied for this session — persisting to settings failed.
            </span>
          ) : (
            <span className="text-[11px] text-ink-faint">
              Also in the command palette: “Toggle theme”.
            </span>
          )}
        </div>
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

      {confirmDialog}
    </div>
  );
}
