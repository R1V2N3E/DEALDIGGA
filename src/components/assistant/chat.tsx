"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import ReactMarkdown from "react-markdown";
import {
  Check,
  ChevronRight,
  Database,
  ExternalLink,
  FileText,
  Globe,
  Plus,
  Radar,
  Sparkles,
  X,
} from "lucide-react";
import type {
  EvidenceRef,
  ProposedAction,
  RegistryCandidateDisplay,
  ToolDisplay,
} from "@/ai/agent";
import {
  companyIdsFromEvidence,
  currentPhase,
  formatElapsed,
  groupLabel,
  groupSteps,
  isLiveSourceTool,
  liveDisplayOfStep,
  proposalDocumentId,
  toolDescription,
  toolLabel,
  type RunListItem,
  type StepGroup,
  type StepState,
  type Turn,
} from "@/lib/assistant-turns";
import {
  assistantPrompts,
  isScreenTool,
  screenerHrefFromScreenArgs,
  stripAssistantBlocks,
} from "@/lib/assistant";
import type { CompanySearchItem } from "@/lib/palette";
import { countryFlag, formatDateTime, timeAgo } from "@/lib/format";
import { Button, cn } from "../ui";
import { ScoreBadge } from "../score";
import type { Tier } from "@/lib/types";

/**
 * Shared conversation rendering (R-10 chat-first, simplified in R-13). One
 * set of components for BOTH assistant containers — the full-page surface on
 * `/` and the Cmd/Ctrl+J side panel. R-13 model: while a run streams, ONE
 * activity strip (pinned above the composer by the containers) says in plain
 * language what is happening; steps render as quiet one-line groups with a
 * status glyph; ALL detail (inputs, result summaries, per-step evidence)
 * lives behind a single "Show work" expander; answers lead, evidence
 * collapses into "Sources (n)". Results stay rich: company cards, LIVE
 * registry blocks (R-11 semantics untouched), proposals, typeset documents.
 * Pure rendering — state lives in use-assistant-chat.tsx, the turn model in
 * src/lib/assistant-turns.ts.
 */

interface ToolInfo {
  name: string;
  description: string;
}

// ---------------------------------------------------------------- turn view

export function TurnView({
  turn,
  tools,
  wide,
  onResolve,
  onApplyScreen,
  onFollowUp,
}: {
  turn: Turn;
  tools?: ToolInfo[];
  /** true on the full-page surface (2-col result grids); false in the panel. */
  wide?: boolean;
  onResolve: (runId: number, proposal: ProposedAction, decision: "confirm" | "reject") => void;
  onApplyScreen: (href: string) => void;
  /** Send a follow-up message (drives the ingest affordance on live cards). */
  onFollowUp?: (prompt: string) => void;
}) {
  const companyIds = turn.final ? companyIdsFromEvidence(turn.final.evidence) : [];
  const stepGroups = groupSteps(turn.steps);
  return (
    <div className="anim-fade-up mb-6">
      {/* User message */}
      <div className="flex justify-end">
        <div className="max-w-[85%] whitespace-pre-wrap rounded-lg rounded-br-sm bg-accent/10 px-3 py-2 text-sm text-ink">
          {turn.question}
        </div>
      </div>

      {/* Interim model text */}
      {turn.texts.map((t, i) => (
        <AnswerText key={i} text={t} className="mt-3" />
      ))}

      {/* Steps: one quiet plain-language line per group (R-13). Live registry
          results keep their unmistakable card group (R-11). */}
      {stepGroups.length > 0 ? (
        <div className="mt-3 flex flex-col gap-1">
          {stepGroups.map((group, i) => (
            <StepLine key={i} group={group} wide={wide} onFollowUp={onFollowUp} />
          ))}
        </div>
      ) : null}

      {/* Proposals as in-chat confirmation cards — actions stay prominent */}
      {turn.proposals.length > 0 && turn.runId !== undefined ? (
        <div className="mt-3 flex flex-col gap-1.5">
          {turn.proposals.map((p) => (
            <ProposalCard
              key={p.id}
              proposal={p}
              onConfirm={() => onResolve(turn.runId!, p, "confirm")}
              onReject={() => onResolve(turn.runId!, p, "reject")}
            />
          ))}
        </div>
      ) : null}

      {/* Final answer + designed results lead; sources collapse (R-13) */}
      {turn.final ? (
        <div className="mt-3">
          <AnswerText text={turn.final.answer} />
          {companyIds.length > 0 ? <CompanyCards ids={companyIds} wide={wide} /> : null}
          {turn.final.evidence.length > 0 ? (
            <SourcesDisclosure evidence={turn.final.evidence} />
          ) : null}
        </div>
      ) : null}

      {/* One expander per turn holds ALL step detail (inputs, results, evidence) */}
      {turn.steps.length > 0 ? (
        <ShowWork steps={turn.steps} tools={tools} onApplyScreen={onApplyScreen} />
      ) : null}

      {/* Status line */}
      <div className="mt-2 flex items-center gap-2 text-[10px] text-ink-faint">
        {turn.status === "interrupted" ? <span>Stopped before the run finished.</span> : null}
        {turn.status === "error" ? (
          <span className="text-flag-gate">Run failed: {turn.error}</span>
        ) : null}
        {turn.status === "done" ? (
          <span title={turn.live ? "Answer produced by the configured LLM" : "Deterministic analyst — grounded template output, no AI analysis"}>
            {turn.live
              ? `${turn.model ?? turn.provider ?? "LLM"} · live`
              : "Deterministic — no AI analysis"}
            {turn.runId !== undefined ? ` · run #${turn.runId}` : ""}
          </span>
        ) : null}
      </div>
    </div>
  );
}

// ------------------------------------------------------------ activity strip

/**
 * THE run-activity state (R-13): one persistent strip, pinned above the
 * composer by both containers while a run streams or a confirmed action
 * executes. Animated presence (pulsing dot; a static accent dot under
 * prefers-reduced-motion), a plain-language phase line from the current
 * step, the LIVE treatment while an external registry is being fetched,
 * and elapsed seconds.
 */
export function ActivityStrip({
  turn,
  executing,
}: {
  /** The currently streaming turn, if any. */
  turn: Turn | null;
  /** Phase text while a confirmed action executes (no streaming turn then). */
  executing?: string | null;
}) {
  if (turn === null && !executing) return null;
  const phase = turn ? currentPhase(turn) : { text: executing ?? "", live: false };
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "anim-fade-in mb-2 flex items-center gap-2.5 rounded-lg border px-3 py-2",
        phase.live ? "border-accent/50 bg-accent/10" : "border-edge2 bg-panel2/60",
      )}
    >
      <span className="pulse-dot size-2 shrink-0 rounded-full bg-accent" aria-hidden />
      {phase.live ? <LiveBadge /> : null}
      <span className="min-w-0 flex-1 truncate text-sm text-ink">{phase.text}</span>
      {/* Keyed by run so the clock restarts when a new run begins. */}
      <ElapsedSeconds key={turn ? turn.key : "executing"} />
    </div>
  );
}

/** Seconds since mount — remounted (via key) whenever a new run starts. */
function ElapsedSeconds() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const startedAt = Date.now();
    const id = window.setInterval(
      () => setSeconds(Math.round((Date.now() - startedAt) / 1000)),
      1000,
    );
    return () => window.clearInterval(id);
  }, []);
  return <span className="tnum shrink-0 text-xs text-ink-faint">{formatElapsed(seconds)}</span>;
}

// ----------------------------------------------------------------- step line

/** Status glyph + one plain-language line per step group — no cards, no JSON. */
function StepLine({
  group,
  wide,
  onFollowUp,
}: {
  group: StepGroup;
  wide?: boolean;
  onFollowUp?: (prompt: string) => void;
}) {
  const liveDisplays = group.steps
    .map((s) => liveDisplayOfStep(s))
    .filter((d): d is Extract<ToolDisplay, { kind: "registry_candidates" }> => d !== null);
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2 text-xs text-ink-dim">
        {group.error ? (
          <X size={12} aria-label="Failed" className="shrink-0 text-flag-gate" />
        ) : group.done ? (
          <Check size={12} aria-label="Done" className="shrink-0 text-ink-faint" />
        ) : (
          <span
            className="pulse-dot size-1.5 shrink-0 rounded-full bg-accent"
            role="img"
            aria-label="Running"
          />
        )}
        <span className={cn("min-w-0 truncate", group.error && "text-flag-gate")}>
          {groupLabel(group)}
        </span>
        {group.live ? <LiveBadge /> : null}
      </div>
      {/* Live registry results stay unmissable (R-11) — simplified container,
          same meaning: accent border, LIVE badge, honest per-source outcomes. */}
      {liveDisplays.map((display, i) => (
        <LiveResultsBlock key={i} display={display} wide={wide} onFollowUp={onFollowUp} />
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ show work

function argsSummary(args: Record<string, unknown>): string {
  const entries = Object.entries(args).filter(([, v]) => v !== undefined && v !== null);
  if (entries.length === 0) return "no arguments";
  return entries
    .map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`)
    .join(" · ");
}

/**
 * The single per-turn expander holding everything that used to clutter the
 * conversation: per-step inputs, result summaries, redactions and evidence.
 * Collapsed by default (R-13 progressive disclosure, U2).
 */
function ShowWork({
  steps,
  tools,
  onApplyScreen,
}: {
  steps: StepState[];
  tools?: ToolInfo[];
  onApplyScreen: (href: string) => void;
}) {
  return (
    <details className="group mt-2">
      <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-[11px] text-ink-faint transition-colors hover:text-ink-dim [&::-webkit-details-marker]:hidden">
        <ChevronRight
          size={11}
          aria-hidden
          className="transition-transform group-open:rotate-90"
        />
        Show work ({steps.length} step{steps.length === 1 ? "" : "s"})
      </summary>
      <div className="mt-1.5 flex flex-col divide-y divide-edge rounded-md border border-edge bg-panel2/30">
        {steps.map((step, i) => (
          <StepDetail key={`${step.tool}-${i}`} step={step} tools={tools} onApplyScreen={onApplyScreen} />
        ))}
      </div>
    </details>
  );
}

function StepDetail({
  step,
  tools,
  onApplyScreen,
}: {
  step: StepState;
  tools?: ToolInfo[];
  onApplyScreen: (href: string) => void;
}) {
  const screenHref =
    isScreenTool(step.tool) && !step.error ? screenerHrefFromScreenArgs(step.args) : null;
  return (
    <div className="px-2.5 py-2 text-[11px] text-ink-dim">
      <div className="flex items-center gap-1.5">
        <span className="font-medium text-ink" title={toolDescription(step.tool, tools)}>
          {toolLabel(step.tool)}
        </span>
        {isLiveSourceTool(step.tool) ? <LiveBadge /> : null}
        {!step.done ? <span className="text-ink-faint">running…</span> : null}
      </div>
      <div className="mt-1 break-words">
        <span className="text-ink-faint">Inputs · </span>
        {argsSummary(step.args)}
      </div>
      {step.summary ? (
        <div className="mt-1">
          <span className="text-ink-faint">Result · </span>
          {step.summary}
        </div>
      ) : null}
      {step.redacted && step.redacted.length > 0 ? (
        <div className="mt-1 text-ink-faint">
          Withheld by the confidential-egress gate: {step.redacted.join("; ")}
        </div>
      ) : null}
      {step.error ? <div className="mt-1 text-flag-gate">{step.error}</div> : null}
      {step.evidence.length > 0 ? <EvidenceChips evidence={step.evidence} /> : null}
      {screenHref ? (
        <button
          className="mt-1.5 inline-flex cursor-pointer items-center gap-1 text-accent hover:underline"
          onClick={() => onApplyScreen(screenHref)}
        >
          <Radar size={11} aria-hidden /> Apply these filters in the screener
        </button>
      ) : null}
    </div>
  );
}

/** Markdown with the §6.4 output guards (no auto-loaded images, full link targets). */
export function AnswerText({ text, className }: { text: string; className?: string }) {
  return (
    <div className={cn("doc max-w-none text-sm leading-relaxed text-ink", className)}>
      <ReactMarkdown
        components={{
          img: ({ src, alt }) => (
            <span className="rounded bg-panel2 px-1.5 py-0.5 text-[11px] text-ink-faint">
              [image not loaded: {typeof src === "string" ? src : (alt ?? "unknown")}]
            </span>
          ),
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noopener noreferrer">
              {children}
              <span className="text-ink-faint"> ({href})</span>
            </a>
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

// ------------------------------------------------------ live registry block

/**
 * The unmistakable "LIVE" marker (R-11): every externally fetched result in
 * chat carries this badge — token-based, so it holds in both themes.
 */
export function LiveBadge() {
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1 rounded-sm bg-accent px-1.5 py-px text-[9px] font-bold uppercase tracking-widest text-app"
      title="Fetched live from the public registries — not (yet) part of your database"
    >
      <Globe size={9} aria-hidden />
      Live
    </span>
  );
}

const SKIP_REASON_TEXT: Record<string, string> = {
  budget_exhausted: "hourly request budget exhausted — try later",
  unsupported: "no criteria search on this source",
  not_searched: "not searched",
  blocked: "blocked by the portal",
  error: "failed",
};

const MAX_LIVE_CARDS = 12;

/**
 * Live registry results as a visually distinct, accent-bordered card group
 * (R-11 source marking) — used for registry_search AND discover_companies,
 * in both the full page and the side panel. Candidates show their
 * new-vs-known state; new ones carry an ingest affordance that goes through
 * the normal confirmation gate.
 */
export function LiveResultsBlock({
  display,
  wide,
  onFollowUp,
}: {
  display: Extract<ToolDisplay, { kind: "registry_candidates" }>;
  wide?: boolean;
  onFollowUp?: (prompt: string) => void;
}) {
  const shown = display.candidates.slice(0, MAX_LIVE_CARDS);
  const overflow = display.candidates.length - shown.length;
  const searched = display.sources.filter((s) => s.ok);
  const skipped = display.sources.filter((s) => !s.ok);
  return (
    <div className="anim-fade-up overflow-hidden rounded-lg border border-accent/50 bg-accent/5">
      {/* Header: LIVE badge + what was searched + per-source outcomes */}
      <div className="border-b border-accent/30 px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <LiveBadge />
          <span className="text-xs font-semibold text-ink">{display.title}</span>
          <span className="min-w-0 truncate text-[11px] text-ink-dim">{display.query}</span>
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[10px]">
          {searched.map((s) => (
            <span key={s.source} className="text-ink-dim">
              <span className="font-medium text-ink">{s.source}</span>
              {" · "}
              {s.count ?? 0}
              {s.total !== undefined && s.total > (s.count ?? 0) ? ` of ${s.total}` : ""}
              {s.warnings?.length ? (
                <span className="text-ink-faint" title={s.warnings.join("\n")}>
                  {" "}
                  ⚠
                </span>
              ) : null}
            </span>
          ))}
          {skipped.map((s) => (
            <span key={s.source} className="text-ink-faint" title={s.detail}>
              <span className="line-through">{s.source}</span>
              {" — "}
              {SKIP_REASON_TEXT[s.reason ?? ""] ?? s.reason ?? "skipped"}
            </span>
          ))}
        </div>
      </div>

      {/* Candidate cards */}
      {shown.length === 0 ? (
        <div className="px-3 py-3 text-xs text-ink-dim">
          No live candidates — the searched registries returned nothing for this query.
        </div>
      ) : (
        <div className={cn("anim-stagger grid gap-1.5 p-2", wide && "sm:grid-cols-2")}>
          {shown.map((c) => (
            <LiveCandidateCard key={c.registryKey} candidate={c} onFollowUp={onFollowUp} />
          ))}
        </div>
      )}
      {overflow > 0 ? (
        <div className="px-3 pb-2 text-[10px] text-ink-faint">
          +{overflow} more candidate{overflow === 1 ? "" : "s"} — listed in the answer text.
        </div>
      ) : null}
    </div>
  );
}

function LiveCandidateCard({
  candidate: c,
  onFollowUp,
}: {
  candidate: RegistryCandidateDisplay;
  onFollowUp?: (prompt: string) => void;
}) {
  const known = c.companyId !== undefined;
  const detail = [c.city, c.industry, c.sizeHint].filter(Boolean).join(" · ");
  const meta = [c.source, c.fetchedAt ? `fetched ${timeAgo(c.fetchedAt)}` : undefined]
    .filter(Boolean)
    .join(" · ");
  return (
    <div
      className="flex items-center gap-2.5 rounded-md border border-edge bg-panel px-2.5 py-2"
      title={meta}
    >
      <span className="text-base" aria-hidden>
        {countryFlag(c.country)}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="truncate text-sm font-medium text-ink">{c.name}</span>
          {c.registryUrl ? (
            <a
              href={c.registryUrl}
              target="_blank"
              rel="noopener noreferrer"
              title={`Open the registry record (${c.registryUrl})`}
              className="shrink-0 text-ink-faint hover:text-accent"
            >
              <ExternalLink size={10} aria-hidden />
            </a>
          ) : null}
        </span>
        <span className="block truncate text-[11px] text-ink-faint">
          <span className="font-mono text-[10px]">{c.registryKey}</span>
          {detail ? ` · ${detail}` : ""}
        </span>
      </span>
      {known ? (
        <Link
          href={`/companies/${c.companyId}`}
          className="inline-flex shrink-0 items-center gap-1 rounded-sm border border-edge bg-panel2/60 px-1.5 py-0.5 text-[10px] text-ink-dim transition-colors hover:border-accent/40 hover:text-ink"
          title="Already ingested — open the stored profile"
        >
          <Database size={9} aria-hidden />
          In your database
        </Link>
      ) : (
        <span className="flex shrink-0 items-center gap-1.5">
          <span className="rounded-sm border border-accent/40 px-1 py-px text-[9px] font-bold uppercase tracking-widest text-accent">
            New
          </span>
          {onFollowUp ? (
            <button
              className="inline-flex cursor-pointer items-center gap-1 rounded-sm bg-accent px-1.5 py-0.5 text-[10px] font-medium text-app transition-opacity hover:opacity-90"
              title="Propose ingesting this company (you confirm before anything runs)"
              onClick={() =>
                onFollowUp(
                  assistantPrompts.ingestCandidate({
                    name: c.name,
                    registryKey: c.registryKey,
                    country: c.country,
                    source: c.source,
                  }),
                )
              }
            >
              <Plus size={10} aria-hidden />
              Ingest…
            </button>
          ) : null}
        </span>
      )}
    </div>
  );
}

// ---------------------------------------------------------- company cards

/**
 * Rich company result cards (R-10 "designed results"): each stored company
 * cited by the answer renders as a card with flag, name, industry/city and
 * its DealScore + DC via the canonical primitives. Data comes from the same
 * read-only lookup the command palette uses.
 */
export function CompanyCards({ ids, wide }: { ids: number[]; wide?: boolean }) {
  const [items, setItems] = useState<CompanySearchItem[] | null>(null);

  useEffect(() => {
    const ctl = new AbortController();
    fetch(`/api/companies/search?ids=${ids.join(",")}`, { signal: ctl.signal })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<{ items: CompanySearchItem[] }>;
      })
      .then((data) => setItems(data.items))
      .catch(() => {
        // Cards are progressive enhancement over the text answer — degrade silently.
        if (!ctl.signal.aborted) setItems([]);
      });
    return () => ctl.abort();
  }, [ids]);

  if (items === null) {
    return (
      <div className={cn("mt-3 grid gap-2", wide && "sm:grid-cols-2")} aria-hidden>
        {ids.slice(0, 4).map((id) => (
          <div key={id} className="shimmer h-[62px] rounded-lg border border-edge bg-panel2/40" />
        ))}
      </div>
    );
  }
  if (items.length === 0) return null;
  return (
    <div className="mt-3">
      {/* R-11 source marking: local-db results are labeled, in contrast to
          the accent "LIVE" treatment on registry fetches. */}
      <div className="mb-1.5 flex items-center gap-1 text-[10px] uppercase tracking-wider text-ink-faint">
        <Database size={9} aria-hidden />
        In your database
      </div>
      <div className={cn("anim-stagger grid gap-2", wide && "sm:grid-cols-2")}>
        {items.map((c) => (
          <Link
            key={c.id}
            href={`/companies/${c.id}`}
            className="card-lift flex items-center gap-3 rounded-lg border border-edge bg-panel px-3 py-2.5 hover:border-edge2"
          >
            <span className="text-base" aria-hidden>
              {countryFlag(c.country)}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium text-ink">{c.name}</span>
              <span className="block truncate text-[11px] text-ink-faint">
                {[c.industryLabel, c.city].filter(Boolean).join(" · ") || c.registryKey}
              </span>
            </span>
            <ScoreBadge
              score={c.dealScore}
              tier={(c.tier as Tier | null) ?? undefined}
              dc={c.dc}
            />
          </Link>
        ))}
      </div>
    </div>
  );
}

// ------------------------------------------------------------ evidence refs

/**
 * Collapsed sources affordance (R-13): the answer leads, the evidence chips
 * are one click away behind "Sources (n)".
 */
export function SourcesDisclosure({ evidence }: { evidence: EvidenceRef[] }) {
  return (
    <details className="group mt-2">
      <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-[11px] text-ink-faint transition-colors hover:text-ink-dim [&::-webkit-details-marker]:hidden">
        <ChevronRight size={11} aria-hidden className="transition-transform group-open:rotate-90" />
        Sources ({evidence.length})
      </summary>
      <EvidenceChips evidence={evidence} />
    </details>
  );
}

function EvidenceChips({ evidence }: { evidence: EvidenceRef[] }) {
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
      {evidence.map((ref, i) => (
        <EvidenceChip key={`${ref.kind}-${ref.registryKey ?? ref.label}-${i}`} refItem={ref} />
      ))}
    </div>
  );
}

function EvidenceChip({ refItem }: { refItem: EvidenceRef }) {
  const meta = [
    refItem.source,
    refItem.fetchedAt ? `fetched ${timeAgo(refItem.fetchedAt)}` : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
  const body = (
    <>
      <span className="max-w-40 truncate">{refItem.label}</span>
      {refItem.registryKey ? (
        <span className="shrink-0 font-mono text-[9px] text-ink-faint">{refItem.registryKey}</span>
      ) : null}
    </>
  );
  const cls =
    "inline-flex items-center gap-1 rounded-sm border border-edge bg-panel2/60 px-1.5 py-px text-[10px] text-ink-dim transition-colors";
  if (refItem.companyId !== undefined) {
    return (
      <a
        href={`/companies/${refItem.companyId}`}
        title={meta || refItem.kind}
        className={cn(cls, "hover:border-accent/40 hover:text-ink")}
      >
        {body}
      </a>
    );
  }
  if (refItem.ref && /^https?:\/\//.test(refItem.ref)) {
    return (
      <a
        href={refItem.ref}
        target="_blank"
        rel="noopener noreferrer"
        title={`${meta ? `${meta} · ` : ""}${refItem.ref}`}
        className={cn(cls, "hover:border-accent/40 hover:text-ink")}
      >
        {body}
        <ExternalLink size={9} aria-hidden />
      </a>
    );
  }
  return (
    <span title={meta || refItem.kind} className={cls}>
      {body}
    </span>
  );
}

// ------------------------------------------------------------ proposal card

const PROPOSAL_STATUS_TEXT: Record<ProposedAction["status"], string> = {
  proposed: "Awaiting your decision",
  executed: "Executed",
  rejected: "Rejected",
  failed: "Failed",
};

export function ProposalCard({
  proposal,
  onConfirm,
  onReject,
}: {
  proposal: ProposedAction;
  onConfirm: () => void;
  onReject: () => void;
}) {
  const pending = proposal.status === "proposed";
  const documentId = proposalDocumentId(proposal);
  return (
    <div
      className={cn(
        "anim-fade-up rounded-md border px-2.5 py-2",
        pending ? "border-accent/40 bg-accent/5" : "border-edge bg-panel2/40",
      )}
    >
      <div className="flex items-start gap-2">
        <Sparkles size={12} aria-hidden className="mt-0.5 shrink-0 text-accent" />
        <div className="min-w-0 flex-1">
          <div className="text-xs font-medium text-ink">{proposal.summary}</div>
          {proposal.note ? <div className="mt-0.5 text-[11px] text-ink-faint">{proposal.note}</div> : null}
          {proposal.requiresReason && pending ? (
            <div className="mt-0.5 text-[11px] text-ink-faint">
              Requires a stored reason on confirmation.
            </div>
          ) : null}
          {!pending ? (
            <div
              className={cn(
                "mt-1 text-[11px]",
                proposal.status === "failed" ? "text-flag-gate" : "text-ink-dim",
              )}
            >
              {PROPOSAL_STATUS_TEXT[proposal.status] ?? proposal.status}
              {proposal.result?.summary ? ` — ${proposal.result.summary}` : ""}
              {proposal.error ? ` — ${proposal.error}` : ""}
            </div>
          ) : null}
        </div>
      </div>
      {pending ? (
        <div className="mt-2 flex justify-end gap-1.5">
          <Button variant="ghost" className="px-2 py-1 text-xs" onClick={onReject}>
            Reject
          </Button>
          <Button variant="primary" className="px-2.5 py-1 text-xs" onClick={onConfirm}>
            Review & confirm…
          </Button>
        </div>
      ) : null}
      {/* Executed dossier/letter: the document renders typeset, in place. */}
      {documentId !== null ? <DocumentBlock documentId={documentId} /> : null}
    </div>
  );
}

// --------------------------------------------------------------- documents

interface DocPayload {
  id: number;
  kind: string;
  content: string;
  provider: string;
  model: string | null;
  createdAt: string;
  companyId: number;
}

/**
 * Typeset container for a stored dossier/letter generated from the chat.
 * Lazy: fetched once when the executed proposal renders.
 */
function DocumentBlock({ documentId }: { documentId: number }) {
  const [doc, setDoc] = useState<DocPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const ctl = new AbortController();
    fetch(`/api/documents/${documentId}`, { signal: ctl.signal })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<{ document: DocPayload }>;
      })
      .then((data) => setDoc(data.document))
      .catch((err: unknown) => {
        if (ctl.signal.aborted) return;
        setError(err instanceof Error ? err.message : "Could not load the document");
      });
    return () => ctl.abort();
  }, [documentId]);

  if (error) {
    return <div className="mt-2 text-[11px] text-flag-gate">Document unavailable: {error}</div>;
  }
  if (!doc) {
    return (
      <div className="mt-2 flex flex-col gap-1.5 rounded-md border border-edge bg-panel p-3" aria-hidden>
        <div className="shimmer h-3 w-2/3 rounded-sm bg-panel2" />
        <div className="shimmer h-3 w-full rounded-sm bg-panel2" />
        <div className="shimmer h-3 w-5/6 rounded-sm bg-panel2" />
      </div>
    );
  }
  return (
    <div className="anim-fade-up mt-2 overflow-hidden rounded-md border border-edge bg-panel">
      <div className="flex items-center gap-2 border-b border-edge px-3 py-2 text-[11px] text-ink-faint">
        <FileText size={12} aria-hidden />
        <span className="font-medium text-ink-dim">
          {doc.kind === "letter" ? "Owner letter (draft)" : "Acquisition dossier"}
        </span>
        <span className="ml-auto">
          {formatDateTime(doc.createdAt)} · {doc.model ?? "deterministic analyst"}
        </span>
      </div>
      <div className="max-h-96 overflow-y-auto px-4 py-3">
        {doc.kind === "letter" ? (
          <pre className="whitespace-pre-wrap font-sans text-[13px] leading-relaxed text-ink">
            {doc.content}
          </pre>
        ) : (
          <AnswerText text={doc.content} />
        )}
      </div>
      <div className="border-t border-edge px-3 py-1.5 text-[11px]">
        <Link href={`/companies/${doc.companyId}`} className="text-accent hover:underline">
          Open on the company profile →
        </Link>
      </div>
    </div>
  );
}

// ----------------------------------------------------------------- history

export function HistoryList({
  runs,
  error,
  onSelect,
}: {
  runs: RunListItem[];
  error: string | null;
  onSelect: (id: number) => void;
}) {
  return (
    <div className="flex-1 overflow-y-auto overscroll-contain p-2">
      {error ? <div className="px-2 py-2 text-xs text-flag-gate">{error}</div> : null}
      {runs.length === 0 ? (
        <div className="px-3 py-8 text-center text-xs text-ink-faint">
          No agent runs yet — every conversation is persisted here with its tool calls and
          proposals.
        </div>
      ) : (
        <ul className="flex flex-col gap-0.5">
          {runs.map((run) => (
            <li key={run.id}>
              <button
                className="w-full cursor-pointer rounded-md px-2.5 py-2 text-left transition-colors hover:bg-panel2"
                onClick={() => onSelect(run.id)}
              >
                <div className="truncate text-xs font-medium text-ink">
                  {stripAssistantBlocks(run.question) || "(empty question)"}
                </div>
                <div className="tnum mt-0.5 flex items-center gap-2 text-[10px] text-ink-faint">
                  <span>#{run.id}</span>
                  <span>{timeAgo(run.startedAt)}</span>
                  <span>{run.live ? (run.model ?? run.provider) : "deterministic"}</span>
                  <span
                    className={cn(
                      run.status === "error" && "text-flag-gate",
                      run.status === "running" && "text-ink-dim",
                    )}
                  >
                    {run.status === "running" ? "interrupted / running" : run.status}
                  </span>
                </div>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
