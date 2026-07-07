"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import {
  Bell,
  Crosshair,
  KanbanSquare,
  LayoutDashboard,
  Radar,
  Settings,
} from "lucide-react";
import { cn } from "./ui";

const NAV = [
  { href: "/", label: "Dashboard", icon: LayoutDashboard },
  { href: "/discovery", label: "Discovery", icon: Radar },
  { href: "/theses", label: "Buy-Boxes", icon: Crosshair },
  { href: "/pipeline", label: "Pipeline", icon: KanbanSquare },
  { href: "/alerts", label: "Watchtower", icon: Bell },
  { href: "/settings", label: "Settings", icon: Settings },
];

export function Sidebar() {
  const pathname = usePathname();
  const [unread, setUnread] = useState(0);
  const [ai, setAi] = useState<{ live: boolean; label: string } | null>(null);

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
        <svg width="28" height="28" viewBox="0 0 64 64" aria-hidden>
          <rect width="64" height="64" rx="14" fill="#10161f" />
          <circle cx="32" cy="32" r="21" fill="none" stroke="#1d2733" strokeWidth="3" />
          <circle cx="32" cy="32" r="13" fill="none" stroke="#1d2733" strokeWidth="3" />
          <path d="M32 32 L47 17" stroke="#34d399" strokeWidth="4" strokeLinecap="round" />
          <circle cx="32" cy="32" r="4.5" fill="#34d399" />
          <circle cx="47" cy="17" r="3" fill="#34d399" />
        </svg>
        <div>
          <div className="text-sm font-bold tracking-tight">DealScout</div>
          <div className="text-[10px] uppercase tracking-widest text-ink-faint">Acquisition OS</div>
        </div>
      </Link>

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
                ai?.live ? "bg-accent shadow-[0_0_6px_#34d399]" : "bg-gold",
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
