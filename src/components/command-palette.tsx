"use client";

import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { usePathname, useRouter } from "next/navigation";
import {
  Bell,
  Bookmark,
  CornerDownLeft,
  Crosshair,
  Globe,
  KanbanSquare,
  LayoutDashboard,
  Link as LinkIcon,
  Plus,
  Radar,
  Search,
  Settings,
  Sparkles,
  SunMoon,
  X,
} from "lucide-react";
import { Spinner, cn } from "./ui";
import { ScoreBadge } from "./score";
import { countryFlag } from "@/lib/format";
import { currentTheme, setTheme } from "@/lib/theme";
import {
  NAV_TARGETS,
  filterByQuery,
  gTargetRoute,
  type CompanySearchItem,
  type NavTarget,
} from "@/lib/palette";
import { savedViewHref, type SavedViewDto } from "@/lib/screener-params";
import { assistantPrompts, openAssistant } from "@/lib/assistant";
import type { Tier } from "@/lib/types";

/**
 * Global command palette + keyboard map (ux charter §1.1, roadmap R-01).
 * `Cmd/Ctrl+K` opens the palette (navigate, fuzzy company search, safe
 * actions on the current entity); `g`-sequences jump to sections; `/`
 * focuses the screen's search input (where one exists); `?` opens the
 * shortcut overlay. Mounted once in the root layout.
 */

/** Sidebar (or anything else) can open the palette without prop drilling. */
export const OPEN_PALETTE_EVENT = "dealdigga:open-palette";

const NAV_ICONS: Record<string, typeof Radar> = {
  home: Sparkles,
  overview: LayoutDashboard,
  screener: Radar,
  theses: Crosshair,
  pipeline: KanbanSquare,
  watchtower: Bell,
  settings: Settings,
};

const emptySubscribe = () => () => {};

/** "⌘" on Apple platforms, "Ctrl" elsewhere — SSR renders the neutral form. */
export function useModKey(): string {
  return useSyncExternalStore(
    emptySubscribe,
    () => (/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl"),
    () => "Ctrl",
  );
}

function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="rounded border border-edge2 bg-panel2 px-1 py-px font-mono text-[10px] leading-4 text-ink-faint">
      {children}
    </kbd>
  );
}

/** Safe quick actions (§1.1): pure data — behavior lives in runAction. */
interface ActionItem {
  id: "ask-assistant" | "discover-live" | "add-pipeline" | "new-thesis" | "copy-link" | "toggle-theme";
  label: string;
  keywords: string[];
  icon: typeof Radar;
}

type PaletteItem =
  | { kind: "company"; company: CompanySearchItem }
  | { kind: "nav"; target: NavTarget }
  | { kind: "view"; view: SavedViewDto }
  | { kind: "action"; action: ActionItem };

function itemKey(item: PaletteItem): string {
  if (item.kind === "company") return `c-${item.company.id}`;
  if (item.kind === "nav") return `n-${item.target.id}`;
  if (item.kind === "view") return `v-${item.view.id}`;
  return `a-${item.action.id}`;
}

const GROUP_LABELS: Record<PaletteItem["kind"], string> = {
  company: "Companies",
  nav: "Navigate",
  view: "Saved views",
  action: "Actions",
};

interface SearchState {
  q: string;
  items: CompanySearchItem[];
  error: string | null;
}

export function CommandPalette() {
  const router = useRouter();
  const pathname = usePathname();
  const mod = useModKey();

  const [open, setOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState<SearchState>({ q: "", items: [], error: null });
  const [activeIndex, setActiveIndex] = useState(0);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  const pendingG = useRef(0);

  const close = useCallback(() => {
    setOpen(false);
    restoreRef.current?.focus?.();
  }, []);

  const openPalette = useCallback(() => {
    restoreRef.current = document.activeElement as HTMLElement | null;
    setQuery("");
    setActionError(null);
    setActiveIndex(0);
    setOpen(true);
  }, []);

  // Focus the input once the dialog is in the DOM.
  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  // ------------------------------------------------------- global keymap

  useEffect(() => {
    function isEditable(target: EventTarget | null): boolean {
      const el = target as HTMLElement | null;
      return Boolean(el?.closest?.("input, textarea, select, [contenteditable]"));
    }
    function modalOpen(): boolean {
      return Boolean(document.querySelector('[aria-modal="true"]'));
    }
    function onKeyDown(e: KeyboardEvent) {
      // Cmd/Ctrl+K toggles from anywhere, including inputs (U1).
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (open) close();
        else if (!modalOpen()) openPalette();
        return;
      }
      if (open || helpOpen) return; // the dialogs own their keys
      if (e.metaKey || e.ctrlKey || e.altKey) {
        pendingG.current = 0;
        return;
      }
      if (isEditable(e.target)) return; // never hijack typing
      if (modalOpen()) return; // never act underneath a modal

      // Second key of a pending `g` sequence (1.5s window).
      if (pendingG.current !== 0 && Date.now() - pendingG.current < 1500) {
        if (e.key === "Shift") return; // allow shifted targets like ","
        pendingG.current = 0;
        const route = gTargetRoute(e.key);
        if (route) {
          e.preventDefault();
          router.push(route);
        }
        return;
      }
      if (e.key === "g") {
        pendingG.current = Date.now();
        return;
      }
      pendingG.current = 0;
      if (e.key === "?") {
        e.preventDefault();
        setHelpOpen(true);
        return;
      }
      if (e.key === "/") {
        // Focus the current screen's search input where one exists (§1.1).
        const target = document.querySelector<HTMLElement>("[data-global-search]");
        if (target) {
          e.preventDefault();
          target.focus();
        }
      }
    }
    function onOpenEvent() {
      if (!open) openPalette();
    }
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener(OPEN_PALETTE_EVENT, onOpenEvent);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener(OPEN_PALETTE_EVENT, onOpenEvent);
    };
  }, [open, helpOpen, openPalette, close, router]);

  // ------------------------------------------------------ company search

  const q = query.trim();
  const showCompanies = open && q.length >= 2;
  // Results render only when they belong to the current query — the effect
  // below never clears state synchronously (derived freshness instead).
  const fresh = search.q === q;
  const results = useMemo(
    () => (showCompanies && fresh ? search.items : []),
    [showCompanies, fresh, search.items],
  );
  const searchError = showCompanies && fresh ? search.error : null;
  const searching = showCompanies && !fresh;

  useEffect(() => {
    if (!open) return;
    const term = query.trim();
    if (term.length < 2) return;
    const ctl = new AbortController();
    const t = setTimeout(() => {
      fetch(`/api/companies/search?q=${encodeURIComponent(term)}&limit=8`, { signal: ctl.signal })
        .then((res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.json() as Promise<{ items: CompanySearchItem[] }>;
        })
        .then((data) => setSearch({ q: term, items: data.items, error: null }))
        .catch((err: unknown) => {
          if (ctl.signal.aborted) return;
          setSearch({
            q: term,
            items: [],
            error: err instanceof Error ? err.message : "Search failed",
          });
        });
    }, 200);
    return () => {
      ctl.abort();
      clearTimeout(t);
    };
  }, [query, open]);

  // --------------------------------------------------------- saved views
  // Static registration on open (R-03b): views are few — fetched once per
  // palette open, thesis-scoped to the screener's URL context when on the
  // screener, every scope elsewhere. Failures degrade to an absent group.

  // Last-known list renders while a fresh fetch lands (views change rarely);
  // the abort guard keeps out-of-order responses from crossing opens.
  const [savedViews, setSavedViews] = useState<SavedViewDto[]>([]);

  useEffect(() => {
    if (!open) return;
    const ctl = new AbortController();
    let url = "/api/views";
    if (window.location.pathname.startsWith("/screener")) {
      const thesis = new URLSearchParams(window.location.search).get("thesis");
      url += `?thesis=${thesis && /^\d+$/.test(thesis) ? thesis : ""}`;
    }
    fetch(url, { signal: ctl.signal })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<{ views: SavedViewDto[] }>;
      })
      .then((data) => setSavedViews(data.views))
      .catch(() => {
        /* palette stays usable without the group */
      });
    return () => ctl.abort();
  }, [open]);

  // ------------------------------------------------------------- actions

  const companyId = useMemo(() => {
    const m = /^\/companies\/(\d+)/.exec(pathname);
    return m ? Number(m[1]) : null;
  }, [pathname]);

  const actions = useMemo<ActionItem[]>(() => {
    // R-11: live discovery is reachable from anywhere via the palette.
    const discoverLive: ActionItem = {
      id: "discover-live",
      label: "Search registries live…",
      keywords: ["discover", "find new companies", "live", "registry", "brreg", "ingest"],
      icon: Globe,
    };
    const addPipeline: ActionItem = {
      id: "add-pipeline",
      label: "Add this company to the pipeline",
      keywords: ["deal", "kanban", "track", "pipeline"],
      icon: KanbanSquare,
    };
    const newThesis: ActionItem = {
      id: "new-thesis",
      label: "New buy-box",
      keywords: ["create", "thesis", "buy box", "criteria"],
      icon: Plus,
    };
    const copyLink: ActionItem = {
      id: "copy-link",
      label: "Copy link to this view",
      keywords: ["share", "url", "clipboard"],
      icon: LinkIcon,
    };
    // Theme toggle (R-05): applies immediately, persists to the settings KV.
    const toggleTheme: ActionItem = {
      id: "toggle-theme",
      label: "Toggle theme (dark / light)",
      keywords: ["dark", "light", "appearance", "mode", "theme", "switch"],
      icon: SunMoon,
    };
    return companyId !== null
      ? [discoverLive, addPipeline, newThesis, copyLink, toggleTheme]
      : [discoverLive, newThesis, copyLink, toggleTheme];
  }, [companyId]);

  const runAction = useCallback(
    async (id: ActionItem["id"]) => {
      if (id === "ask-assistant") {
        // Ask-or-jump: whatever was typed becomes the assistant prompt.
        const prompt = query.trim();
        close();
        openAssistant(prompt ? { prompt, send: true } : {});
        return;
      }
      if (id === "discover-live") {
        // R-11: typed criteria run immediately; otherwise the discovery
        // template lands in the composer for the user to complete.
        const criteria = query.trim();
        close();
        openAssistant({ prompt: assistantPrompts.discoverCompanies(criteria), send: criteria.length > 0 });
        return;
      }
      if (id === "new-thesis") {
        close();
        router.push("/theses?new=1");
        return;
      }
      if (id === "copy-link") {
        void navigator.clipboard.writeText(window.location.href);
        close();
        return;
      }
      if (id === "toggle-theme") {
        const next = currentTheme() === "dark" ? "light" : "dark";
        setActionBusy(true);
        const persisted = await setTheme(next); // applies before the fetch
        setActionBusy(false);
        if (persisted) close();
        // Honest failure state: the switch is visible, persistence is not.
        else setActionError("Theme switched — saving the preference failed");
        return;
      }
      // add-pipeline: single add at `identified` — idempotent, not on the
      // §1.2 matrix (only stage changes past `contacted` are guarded).
      if (companyId === null) return;
      setActionBusy(true);
      setActionError(null);
      try {
        const res = await fetch("/api/pipeline", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ companyId }),
        });
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(data.error ?? `HTTP ${res.status}`);
        }
        close();
        router.refresh();
      } catch (err) {
        setActionError(err instanceof Error ? err.message : "Adding to pipeline failed");
      } finally {
        setActionBusy(false);
      }
    },
    [companyId, close, router, query],
  );

  // ------------------------------------------------------- filtered list

  const navMatches = useMemo(
    () => filterByQuery(NAV_TARGETS, query, (t) => ({ label: t.label, keywords: t.keywords })),
    [query],
  );
  const viewMatches = useMemo(
    () =>
      filterByQuery(savedViews, query, (v) => ({
        label: v.name,
        keywords: ["view", "saved view", v.thesisName ?? "any buy-box"],
      })),
    [savedViews, query],
  );
  const actionMatches = useMemo(
    () => filterByQuery(actions, query, (a) => ({ label: a.label, keywords: a.keywords })),
    [actions, query],
  );

  // Ask-or-jump (R-09): the assistant entry always matches — whatever was
  // typed can be handed over as a question instead of a jump.
  const askItem = useMemo<PaletteItem>(
    () => ({
      kind: "action",
      action: {
        id: "ask-assistant",
        label: q ? `Ask the assistant: “${q}”` : "Ask the AI assistant",
        keywords: [],
        icon: Sparkles,
      },
    }),
    [q],
  );

  const flat = useMemo<PaletteItem[]>(
    () => [
      ...results.map((company) => ({ kind: "company", company }) as const),
      ...navMatches.map((target) => ({ kind: "nav", target }) as const),
      ...viewMatches.map((view) => ({ kind: "view", view }) as const),
      ...actionMatches.map((action) => ({ kind: "action", action }) as const),
      askItem,
    ],
    [results, navMatches, viewMatches, actionMatches, askItem],
  );

  const active = flat.length === 0 ? -1 : Math.min(activeIndex, flat.length - 1);

  useEffect(() => {
    if (active < 0) return;
    document.getElementById(`palette-opt-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const runItem = useCallback(
    (item: PaletteItem) => {
      if (actionBusy) return;
      if (item.kind === "company") {
        close();
        router.push(`/companies/${item.company.id}`);
      } else if (item.kind === "nav") {
        close();
        router.push(item.target.route);
      } else if (item.kind === "view") {
        // Jumping to a saved view = navigating to its URL (S6/S7).
        close();
        router.push(savedViewHref(item.view));
      } else {
        void runAction(item.action.id);
      }
    },
    [actionBusy, close, router, runAction],
  );

  function onInputKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((i) => Math.min(flat.length - 1, Math.max(0, i + 1)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((i) => Math.max(0, Math.min(flat.length - 1, i) - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (active >= 0) runItem(flat[active]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "Tab") {
      // Combobox focus trap: focus lives on the input while the palette is open.
      e.preventDefault();
    }
  }

  // ------------------------------------------------------------ rendering

  // Only the always-present ask-assistant entry left (U4 honest state).
  const nothingMatches = flat.length === 1 && !searching && q.length > 0;

  return (
    <>
      {open ? (
        <div
          className="anim-fade-in fixed inset-0 z-50 flex items-start justify-center bg-scrim p-4 pt-[12vh]"
          onClick={close}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Command palette"
            className="anim-fade-up w-full max-w-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="overflow-hidden rounded-xl border border-edge2 bg-panel shadow-modal">
              <div className="flex items-center gap-2 border-b border-edge px-3">
                <Search size={14} aria-hidden className="shrink-0 text-ink-faint" />
                <input
                  ref={inputRef}
                  role="combobox"
                  aria-expanded="true"
                  aria-controls="palette-listbox"
                  aria-activedescendant={active >= 0 ? `palette-opt-${active}` : undefined}
                  aria-label="Search commands and companies"
                  placeholder="Jump to a company, section or action…"
                  className="h-11 w-full bg-transparent text-sm text-ink outline-none placeholder:text-ink-faint"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setActiveIndex(0);
                    setActionError(null);
                  }}
                  onKeyDown={onInputKeyDown}
                />
                {actionBusy ? <Spinner className="size-3.5 shrink-0" /> : <Kbd>esc</Kbd>}
              </div>

              <div
                id="palette-listbox"
                role="listbox"
                aria-label="Results"
                className="max-h-[min(420px,60vh)] overflow-y-auto overscroll-contain p-1.5"
              >
                {searching && results.length === 0 ? (
                  <>
                    <PaletteGroupLabel text="Companies" />
                    <div className="flex h-10 items-center gap-2 px-2.5 text-sm text-ink-faint">
                      <Spinner className="size-3.5" /> Searching the universe…
                    </div>
                  </>
                ) : null}
                {searchError ? (
                  <div className="px-2.5 py-3 text-sm text-flag-gate">
                    Company search failed ({searchError}) — edit the query to retry.
                  </div>
                ) : null}

                {flat.map((item, i) => {
                  const prev = flat[i - 1];
                  const header = !prev || prev.kind !== item.kind;
                  return (
                    <Fragment key={itemKey(item)}>
                      {header ? <PaletteGroupLabel text={GROUP_LABELS[item.kind]} /> : null}
                      <div
                        id={`palette-opt-${i}`}
                        role="option"
                        aria-selected={i === active}
                        className={cn(
                          "flex h-10 cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-sm",
                          i === active ? "bg-accent/10 text-ink" : "text-ink-dim hover:bg-panel2",
                        )}
                        onMouseMove={() => setActiveIndex(i)}
                        onClick={() => runItem(item)}
                      >
                        <PaletteItemContent item={item} />
                      </div>
                    </Fragment>
                  );
                })}

                {/* Honest empty state (U4): why it's empty + what to try. */}
                {nothingMatches ? (
                  <div className="px-2.5 py-6 text-center text-sm text-ink-dim">
                    No matches for “{q}” — try a company name, a registry id, or a section like
                    “pipeline”. Only ingested companies are searchable — or hand the question to
                    the assistant above.
                  </div>
                ) : null}
              </div>

              <div className="flex items-center gap-3 border-t border-edge px-3 py-2 text-[11px] text-ink-faint">
                <span className="flex items-center gap-1">
                  <Kbd>↑</Kbd>
                  <Kbd>↓</Kbd> navigate
                </span>
                <span className="flex items-center gap-1">
                  <Kbd>
                    <CornerDownLeft size={9} aria-label="Enter" />
                  </Kbd>{" "}
                  select
                </span>
                <span className="flex items-center gap-1">
                  <Kbd>esc</Kbd> close
                </span>
                {actionError ? (
                  <span className="ml-auto truncate text-flag-gate">{actionError}</span>
                ) : (
                  <span className="ml-auto">{mod}K</span>
                )}
              </div>
            </div>
          </div>
        </div>
      ) : null}

      <ShortcutOverlay open={helpOpen} mod={mod} onClose={() => setHelpOpen(false)} />
    </>
  );
}

function PaletteGroupLabel({ text }: { text: string }) {
  return (
    <div className="px-2.5 pb-1 pt-2 text-[10px] font-medium uppercase tracking-wider text-ink-faint">
      {text}
    </div>
  );
}

function PaletteItemContent({ item }: { item: PaletteItem }) {
  if (item.kind === "company") {
    const { company } = item;
    return (
      <>
        <span className="shrink-0 text-base leading-none">{countryFlag(company.country)}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium text-ink">{company.name}</span>
          <span className="block truncate font-mono text-[10px] text-ink-faint">
            {company.registryKey}
            {company.city ? ` · ${company.city}` : ""}
          </span>
        </span>
        <ScoreBadge
          score={company.dealScore}
          tier={(company.tier as Tier | null) ?? undefined}
          dc={company.dc}
        />
      </>
    );
  }
  if (item.kind === "nav") {
    const Icon = NAV_ICONS[item.target.id] ?? Radar;
    return (
      <>
        <Icon size={15} aria-hidden className="shrink-0 text-ink-faint" />
        <span className="min-w-0 flex-1 truncate">Go to {item.target.label}</span>
        <span className="flex shrink-0 items-center gap-1">
          <Kbd>g</Kbd>
          <Kbd>{item.target.gKey}</Kbd>
        </span>
      </>
    );
  }
  if (item.kind === "view") {
    return (
      <>
        <Bookmark size={15} aria-hidden className="shrink-0 text-ink-faint" />
        <span className="min-w-0 flex-1 truncate">{item.view.name}</span>
        <span className="max-w-40 shrink-0 truncate text-[10px] uppercase tracking-wider text-ink-faint">
          {item.view.thesisName ?? "Any buy-box"}
        </span>
      </>
    );
  }
  const Icon = item.action.icon;
  return (
    <>
      <Icon size={15} aria-hidden className="shrink-0 text-ink-faint" />
      <span className="min-w-0 flex-1 truncate">{item.action.label}</span>
    </>
  );
}

// ------------------------------------------------------- shortcut overlay

interface ShortcutRow {
  keys: string[];
  label: string;
  scope?: string;
}

/** `?` overlay (§1.1) — every shipped shortcut registers here (§6.2). */
function shortcutRows(mod: string): ShortcutRow[] {
  return [
    { keys: [mod, "K"], label: "Command palette — navigate, find a company, run actions" },
    { keys: [mod, "J"], label: "AI assistant — ask about your data, propose actions" },
    ...NAV_TARGETS.map((t) => ({ keys: ["g", t.gKey], label: `Go to ${t.label}` })),
    { keys: ["/"], label: "Focus the search input", scope: "Screener" },
    { keys: ["j", "k"], label: "Next / previous row", scope: "Screener" },
    { keys: ["Enter"], label: "Open the focused row", scope: "Screener" },
    { keys: ["e"], label: "Expand the focused row's score breakdown", scope: "Screener" },
    { keys: ["x"], label: "Toggle selection on the focused row", scope: "Screener" },
    { keys: ["a"], label: "Add focused/selected companies to the pipeline", scope: "Screener" },
    { keys: ["Esc"], label: "Close palette/dialog, then clear selection" },
    { keys: ["?"], label: "This overlay" },
  ];
}

function ShortcutOverlay({
  open,
  mod,
  onClose,
}: {
  open: boolean;
  mod: string;
  onClose: () => void;
}) {
  if (!open) return null;
  return <ShortcutOverlayContent mod={mod} onClose={onClose} />;
}

function ShortcutOverlayContent({ mod, onClose }: { mod: string; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const restore = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    return () => restore?.focus?.();
  }, []);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts"
        className="w-full max-w-md"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
          if (e.key === "Tab") e.preventDefault(); // single focusable: the close button
        }}
      >
        <div className="overflow-hidden rounded-xl border border-edge2 bg-panel shadow-modal">
          <div className="flex items-center justify-between border-b border-edge px-4 py-3">
            <h2 className="text-sm font-semibold tracking-tight">Keyboard shortcuts</h2>
            <button
              ref={closeRef}
              aria-label="Close shortcuts overlay"
              className="cursor-pointer rounded-md p-1 text-ink-faint outline-offset-2 hover:text-ink focus-visible:outline focus-visible:outline-accent"
              onClick={onClose}
            >
              <X size={14} />
            </button>
          </div>
          <ul className="max-h-[60vh] overflow-y-auto p-2">
            {shortcutRows(mod).map((row) => (
              <li
                key={row.keys.join("+") + row.label}
                className="flex items-center gap-3 rounded-md px-2 py-1.5 text-sm text-ink-dim"
              >
                <span className="flex w-20 shrink-0 items-center gap-1">
                  {row.keys.map((k) => (
                    <Kbd key={k}>{k}</Kbd>
                  ))}
                </span>
                <span className="min-w-0 flex-1">{row.label}</span>
                {row.scope ? (
                  <span className="shrink-0 text-[10px] uppercase tracking-wider text-ink-faint">
                    {row.scope}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
