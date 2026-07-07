"use client";

import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import {
  Bell,
  Crosshair,
  KanbanSquare,
  LayoutDashboard,
  Radar,
  Search,
  Settings,
  Sparkles,
} from "lucide-react";
import { cn } from "./ui";
import { OPEN_PALETTE_EVENT, useModKey } from "./command-palette";
import {
  ASSISTANT_ACTIVITY_EVENT,
  openAssistant,
  type AssistantActivityDetail,
} from "@/lib/assistant";

const NAV = [
  { href: "/", label: "Home", icon: Sparkles },
  { href: "/overview", label: "Overview", icon: LayoutDashboard },
  { href: "/screener", label: "Screener", icon: Radar },
  { href: "/theses", label: "Buy-Boxes", icon: Crosshair },
  { href: "/pipeline", label: "Pipeline", icon: KanbanSquare },
  { href: "/alerts", label: "Watchtower", icon: Bell },
  { href: "/settings", label: "Settings", icon: Settings },
];

export function Sidebar() {
  const pathname = usePathname();
  const [unread, setUnread] = useState(0);
  const [ai, setAi] = useState<{ live: boolean; label: string } | null>(null);
  const [researching, setResearching] = useState(false);
  const mod = useModKey();

  // R-13 global research indicator: the assistant entry pulses from ANY
  // route while a run is active (the chat containers broadcast activity).
  useEffect(() => {
    function onActivity(e: Event) {
      setResearching(Boolean((e as CustomEvent<AssistantActivityDetail>).detail?.active));
    }
    window.addEventListener(ASSISTANT_ACTIVITY_EVENT, onActivity);
    return () => window.removeEventListener(ASSISTANT_ACTIVITY_EVENT, onActivity);
  }, []);

  useEffect(() => {
    fetch("/api/alerts")
      .then((r) => r.json())
      .then((d: { alerts?: { read: boolean }[] }) =>
        setUnread((d.alerts ?? []).filter((a) => !a.read).length),
      )
      .catch(() => {});
    fetch("/api/settings")
      .then((r) => r.json())
      .then((d: { ai?: { live: boolean; label: string } }) => setAi(d.ai ?? null))
      .catch(() => {});
  }, [pathname]);

  return (
    <aside className="fixed inset-y-0 left-0 z-20 flex w-56 flex-col border-r border-edge bg-panel/60 backdrop-blur">
      <Link href="/" className="flex items-center gap-2.5 px-4 py-4">
        {/* DEALDIGGA mark (public/brand) — the favicon in src/app/icon.svg is
            the simplified geometric version of the same mark. */}
        <Image
          src="/brand/dealdigga-mark.png"
          alt=""
          width={28}
          height={28}
          priority
          className="rounded-lg"
          aria-hidden
        />
        <div>
          <div className="text-sm font-bold uppercase tracking-tight">
            Deal<span className="text-ink-dim">Digga</span>
          </div>
          <div className="text-[10px] uppercase tracking-widest text-ink-faint">Acquisition OS</div>
        </div>
      </Link>

      {/* Palette affordance for mouse users; the shortcut stays primary (§1.1). */}
      <div className="flex flex-col gap-1 px-2">
        <button
          type="button"
          onClick={() => window.dispatchEvent(new Event(OPEN_PALETTE_EVENT))}
          className="flex w-full cursor-pointer items-center gap-2 rounded-lg border border-edge2 bg-panel2/50 px-3 py-1.5 text-[13px] text-ink-faint transition-colors hover:border-edge2 hover:text-ink-dim"
        >
          <Search size={13} aria-hidden />
          Search…
          <kbd className="ml-auto rounded border border-edge2 bg-panel px-1 py-px font-mono text-[10px] text-ink-faint">
            {mod}K
          </kbd>
        </button>
        {/* Assistant affordance (R-09); Cmd/Ctrl+J stays primary. While a
            run is active it becomes the global research indicator (R-13). */}
        <button
          type="button"
          onClick={() => openAssistant()}
          title={researching ? "Assistant is researching… — click to open" : undefined}
          className={cn(
            "flex w-full cursor-pointer items-center gap-2 rounded-lg border bg-panel2/50 px-3 py-1.5 text-[13px] transition-colors",
            researching
              ? "border-accent/50 text-accent"
              : "border-edge2 text-ink-faint hover:border-edge2 hover:text-ink-dim",
          )}
        >
          {researching ? (
            <span className="pulse-dot size-2 shrink-0 rounded-full bg-accent" aria-hidden />
          ) : (
            <Sparkles size={13} aria-hidden />
          )}
          {researching ? "Researching…" : "Assistant…"}
          <kbd className="ml-auto rounded border border-edge2 bg-panel px-1 py-px font-mono text-[10px] text-ink-faint">
            {mod}J
          </kbd>
        </button>
      </div>

      <nav className="mt-2 flex flex-col gap-0.5 px-2">
        {NAV.map(({ href, label, icon: Icon }) => {
          const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
          return (
            <Link
              key={href}
              href={href}
              className={cn(
                "flex items-center gap-2.5 rounded-lg px-3 py-2 text-[13px] font-medium transition-colors",
                active
                  ? "bg-accent/10 text-accent"
                  : "text-ink-dim hover:bg-panel2 hover:text-ink",
              )}
            >
              <Icon size={16} strokeWidth={2} />
              {label}
              {href === "/alerts" && unread > 0 ? (
                <span className="tnum ml-auto rounded-full bg-accent/15 px-1.5 py-0.5 text-[10px] font-semibold text-accent">
                  {unread}
                </span>
              ) : null}
            </Link>
          );
        })}
      </nav>

      <div className="mt-auto px-3 pb-4">
        <div className="rounded-lg border border-edge bg-panel2/50 px-3 py-2.5">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-ink-dim">
            <span
              className={cn(
                "size-1.5 rounded-full",
                // Fallback mode is a normal state, not a warning — neutral dot.
                ai?.live ? "bg-positive" : "bg-ink-faint",
              )}
            />
            AI layer
          </div>
          <div className="mt-1 truncate text-[11px] text-ink-faint" title={ai?.label}>
            {ai ? ai.label : "…"}
          </div>
        </div>
      </div>
    </aside>
  );
}
