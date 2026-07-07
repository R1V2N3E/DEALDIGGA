"use client";

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Button, Card, Input, cn } from "./ui";

/**
 * ConfirmDialog — the canonical guard for consequential actions
 * (ux charter §1.2 matrix, §5 component rules). One component for the whole
 * app: restates target + impact in the body, buttons name the action (never
 * "OK"), optional mandatory-reason field (`passed`/stage regression) and
 * type-to-confirm variant (bulk-destructive). Accessible: focus trap, focus
 * restore, `Esc` cancels, `aria-modal` + labelled title.
 */

export interface ConfirmOptions {
  title: string;
  /** Context per U5: what happens, to what/how many, with what consequence. */
  body?: ReactNode;
  /** Names the action, e.g. "Advance to LOI", "Remove deal" — never "OK". */
  actionLabel: string;
  /** danger = destructive (red); default accent otherwise. */
  tone?: "primary" | "danger";
  /** §1.2: mandatory stored reason; confirm stays disabled until non-empty. */
  reason?: { label: string; placeholder?: string };
  /** §5: bulk-destructive variant — user must type this exact string. */
  typeToConfirm?: string;
}

export interface ConfirmResult {
  confirmed: boolean;
  /** Trimmed reason text when the dialog required one; "" otherwise. */
  reason: string;
}

interface ConfirmDialogProps extends ConfirmOptions {
  /** Body may also be passed as children (declarative usage). */
  children?: ReactNode;
  /** Keeps the dialog open with a working state during the mutation. */
  busy?: boolean;
  onConfirm: (reason: string) => void;
  onCancel: () => void;
}

export function ConfirmDialog({ open, ...props }: ConfirmDialogProps & { open: boolean }) {
  // Mount fresh per open: drafts reset via remount, focus restores on close.
  if (!open) return null;
  return <ConfirmDialogContent {...props} />;
}

const FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

function ConfirmDialogContent({
  title,
  body,
  children,
  actionLabel,
  tone = "primary",
  reason,
  typeToConfirm,
  busy,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const titleId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const [reasonDraft, setReasonDraft] = useState("");
  const [typedDraft, setTypedDraft] = useState("");

  // Move focus in on mount, remember where it came from, restore on close.
  useEffect(() => {
    const restore = document.activeElement as HTMLElement | null;
    const container = containerRef.current;
    const target =
      container?.querySelector<HTMLElement>("textarea, input") ??
      container?.querySelector<HTMLElement>("[data-confirm-action]") ??
      container;
    target?.focus();
    return () => restore?.focus?.();
  }, []);

  const ready =
    (!reason || reasonDraft.trim().length > 0) &&
    (!typeToConfirm || typedDraft === typeToConfirm);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        if (!busy) onCancel();
        return;
      }
      if (e.key !== "Tab") return;
      // Focus trap: Tab cycles inside the dialog.
      const nodes = containerRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE);
      if (!nodes || nodes.length === 0) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    },
    [busy, onCancel],
  );

  return (
    <div
      className="anim-fade-in fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4"
      onClick={() => !busy && onCancel()}
    >
      <div
        ref={containerRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={handleKeyDown}
        onClick={(e) => e.stopPropagation()}
        className="anim-fade-up w-full max-w-md outline-none"
      >
        <Card className="shadow-modal">
          <div className="p-4">
            <h2 id={titleId} className="text-base font-semibold tracking-tight">
              {title}
            </h2>
            <div className="mt-2 text-sm text-ink-dim">{body ?? children}</div>

            {reason ? (
              <div className="mt-3">
                <label
                  htmlFor={`${titleId}-reason`}
                  className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-ink-faint"
                >
                  {reason.label}
                </label>
                <textarea
                  id={`${titleId}-reason`}
                  className="w-full rounded-md border border-edge2 bg-panel2/60 px-2.5 py-1.5 text-sm text-ink placeholder:text-ink-faint focus:border-accent/50 focus:outline-none focus:ring-1 focus:ring-accent/30"
                  rows={2}
                  required
                  value={reasonDraft}
                  placeholder={reason.placeholder ?? "Required — stored with the deal"}
                  onChange={(e) => setReasonDraft(e.target.value)}
                />
              </div>
            ) : null}

            {typeToConfirm ? (
              <div className="mt-3">
                <label
                  htmlFor={`${titleId}-type`}
                  className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-ink-faint"
                >
                  Type <span className="tnum font-mono text-ink">{typeToConfirm}</span> to confirm
                </label>
                <Input
                  id={`${titleId}-type`}
                  autoComplete="off"
                  value={typedDraft}
                  onChange={(e) => setTypedDraft(e.target.value)}
                />
              </div>
            ) : null}

            <div className="mt-4 flex justify-end gap-2">
              <Button variant="ghost" onClick={onCancel} disabled={busy}>
                Cancel
              </Button>
              <Button
                data-confirm-action
                variant={tone === "danger" ? "danger" : "primary"}
                className={cn(tone === "danger" && "bg-rose2/15")}
                disabled={busy || !ready}
                onClick={() => onConfirm(reasonDraft.trim())}
              >
                {busy ? "Working…" : actionLabel}
              </Button>
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
}

/**
 * Imperative confirmation for event handlers:
 *
 *   const { confirm, confirmDialog } = useConfirm();
 *   const res = await confirm({ title, body, actionLabel, ... });
 *   if (res.confirmed) { ...mutate, showing a pending state (§1.3)... }
 *
 * Render `{confirmDialog}` once in the component's tree.
 */
export function useConfirm(): {
  confirm: (opts: ConfirmOptions) => Promise<ConfirmResult>;
  confirmDialog: ReactNode;
} {
  const [opts, setOpts] = useState<ConfirmOptions | null>(null);
  const resolverRef = useRef<((result: ConfirmResult) => void) | null>(null);

  const confirm = useCallback(
    (next: ConfirmOptions) =>
      new Promise<ConfirmResult>((resolve) => {
        resolverRef.current = resolve;
        setOpts(next);
      }),
    [],
  );

  const settle = useCallback((result: ConfirmResult) => {
    resolverRef.current?.(result);
    resolverRef.current = null;
    setOpts(null);
  }, []);

  const confirmDialog = opts ? (
    <ConfirmDialog
      open
      {...opts}
      onConfirm={(reason) => settle({ confirmed: true, reason })}
      onCancel={() => settle({ confirmed: false, reason: "" })}
    />
  ) : null;

  return { confirm, confirmDialog };
}
