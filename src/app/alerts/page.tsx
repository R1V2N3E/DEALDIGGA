"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Bell, CheckCheck, Radar, Sparkles, TrendingUp } from "lucide-react";
import { Badge, Button, Card, EmptyState, Spinner, cn } from "@/components/ui";
import { AskAiButton } from "@/components/assistant/ask-ai";
import { assistantPrompts } from "@/lib/assistant";
import { timeAgo } from "@/lib/format";

interface Alert {
  id: number;
  type: string;
  title: string;
  body: string | null;
  companyId: number | null;
  thesisId: number | null;
  read: boolean;
  createdAt: string;
}

// Monitoring signals are not engine risks — no warm tones here (§4.4).
const TYPE_META: Record<string, { icon: typeof Bell; tone: "green" | "sky" | "amber" | "neutral" }> = {
  new_match: { icon: Sparkles, tone: "green" },
  score_change: { icon: TrendingUp, tone: "sky" },
  sync: { icon: Radar, tone: "neutral" },
};

export default function AlertsPage() {
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<string>("");

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/alerts");
      const data = (await res.json()) as { alerts: Alert[] };
      setAlerts(data.alerts);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function markAll() {
    await fetch("/api/alerts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ all: true }),
    });
    load();
  }

  const filtered = filter ? alerts.filter((a) => a.type === filter) : alerts;
  const unread = alerts.filter((a) => !a.read).length;

  return (
    <div className="mx-auto max-w-4xl">
      <div className="flex items-end justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Watchtower</h1>
          <p className="mt-0.5 text-sm text-ink-dim">
            Signals from every scan: new matches, score moves, sync summaries. {unread} unread.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {/* Assistant affordance (R-09): triage grouped by urgency. */}
          <AskAiButton
            prompt={assistantPrompts.triageAlerts()}
            className="px-2.5 py-1.5 text-xs"
            title="Ask the assistant to group unread alerts by urgency and suggest next steps"
          >
            Triage my alerts
          </AskAiButton>
          <Button onClick={markAll} disabled={unread === 0}>
            <CheckCheck size={14} /> Mark all read
          </Button>
        </div>
      </div>

      <div className="mt-4 flex gap-2">
        {["", "new_match", "score_change", "sync"].map((t) => (
          <button
            key={t}
            onClick={() => setFilter(t)}
            className={cn(
              "rounded-full border px-3 py-1 text-xs transition-colors",
              filter === t
                ? "border-accent/40 bg-accent/10 text-accent"
                : "border-edge2 text-ink-dim hover:text-ink",
            )}
          >
            {t === "" ? "All" : t.replace("_", " ")}
          </button>
        ))}
      </div>

      <Card className="mt-4 overflow-hidden">
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-16 text-sm text-ink-dim">
            <Spinner /> Loading…
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-6">
            <EmptyState
              icon={<Bell size={28} />}
              title="No alerts yet"
              body="Run a scan — the watchtower reports new matches and score changes here."
              action={
                <AskAiButton prompt="Run a registry scan for my active buy-box so the watchtower has fresh signals to report.">
                  Have the assistant run a scan
                </AskAiButton>
              }
            />
          </div>
        ) : (
          <ul className="divide-y divide-edge">
            {filtered.map((a) => {
              const meta = TYPE_META[a.type] ?? { icon: Bell, tone: "neutral" as const };
              const Icon = meta.icon;
              const inner = (
                <div className="flex items-start gap-3 px-4 py-3">
                  <span
                    className={cn(
                      "mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg border",
                      meta.tone === "green" && "border-positive/30 bg-positive/10 text-positive",
                      meta.tone === "amber" && "border-gold/30 bg-gold/10 text-gold",
                      meta.tone === "sky" && "border-sky2/30 bg-sky2/10 text-sky2",
                      meta.tone === "neutral" && "border-edge2 bg-panel2 text-ink-dim",
                    )}
                  >
                    <Icon size={13} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className={cn("text-sm", a.read ? "text-ink-dim" : "font-medium text-ink")}>
                      {a.title}
                    </div>
                    {a.body ? <div className="mt-0.5 text-xs text-ink-faint">{a.body}</div> : null}
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <span className="text-[11px] text-ink-faint">{timeAgo(a.createdAt)}</span>
                    {!a.read ? <Badge tone="green">new</Badge> : null}
                  </div>
                </div>
              );
              return (
                <li key={a.id} className={cn("transition-colors hover:bg-panel2/50", !a.read && "bg-accent/[0.02]")}>
                  {a.companyId ? <Link href={`/companies/${a.companyId}`}>{inner}</Link> : inner}
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}
