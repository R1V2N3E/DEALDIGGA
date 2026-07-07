import type { ButtonHTMLAttributes, ComponentProps, ReactNode, SelectHTMLAttributes } from "react";

export function cn(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}

type ButtonVariant = "primary" | "ghost" | "outline" | "danger";

export function Button({
  variant = "outline",
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant }) {
  const styles: Record<ButtonVariant, string> = {
    primary: "bg-accent text-app font-semibold hover:bg-accent-dim border border-accent-dim",
    outline: "border border-edge2 text-ink hover:bg-panel2",
    ghost: "text-ink-dim hover:text-ink hover:bg-panel2",
    danger: "border border-rose2/40 text-rose2 hover:bg-rose2/10",
  };
  return (
    <button
      className={cn(
        "inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-sm transition-colors disabled:opacity-45 disabled:pointer-events-none cursor-pointer",
        styles[variant],
        className,
      )}
      {...props}
    />
  );
}

export function Card({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className={cn("rounded-xl border border-edge bg-panel/80 backdrop-blur-sm", className)}>
      {children}
    </div>
  );
}

export function CardHeader({
  title,
  subtitle,
  action,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-edge px-4 py-3">
      <div>
        <div className="text-sm font-semibold tracking-tight">{title}</div>
        {subtitle ? <div className="mt-0.5 text-xs text-ink-dim">{subtitle}</div> : null}
      </div>
      {action}
    </div>
  );
}

export function Badge({
  tone = "neutral",
  className,
  children,
}: {
  tone?: "neutral" | "green" | "amber" | "sky" | "rose";
  className?: string;
  children: ReactNode;
}) {
  // amber/rose are the charter §4.4 risk band — engine-detected warnings and
  // errors only, never decorative. green = positive/live status (cool band).
  // (An unused raw-palette `violet` tone was removed in R-05 — §6.6 bans
  // one-off colors; reintroduce only as a semantic token if ever needed.)
  const tones = {
    neutral: "bg-panel2 text-ink-dim border-edge2",
    green: "bg-positive/10 text-positive border-positive/30",
    amber: "bg-gold/10 text-gold border-gold/30",
    sky: "bg-sky2/10 text-sky2 border-sky2/30",
    rose: "bg-rose2/10 text-rose2 border-rose2/30",
  };
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap",
        tones[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

export function Input({ className, ...props }: ComponentProps<"input">) {
  return (
    <input
      className={cn(
        "w-full rounded-md border border-edge2 bg-panel2/60 px-2.5 py-1.5 text-sm text-ink placeholder:text-ink-faint focus:border-accent/50 focus:outline-none focus:ring-1 focus:ring-accent/30",
        className,
      )}
      {...props}
    />
  );
}

export function Select({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={cn(
        "rounded-md border border-edge2 bg-panel2/60 px-2.5 py-1.5 text-sm text-ink focus:border-accent/50 focus:outline-none",
        className,
      )}
      {...props}
    />
  );
}

export function Label({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <label className={cn("mb-1 block text-[11px] font-medium uppercase tracking-wider text-ink-faint", className)}>
      {children}
    </label>
  );
}

export function Spinner({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-block size-4 animate-spin rounded-full border-2 border-ink-faint border-t-accent align-middle",
        className,
      )}
    />
  );
}

export function EmptyState({
  icon,
  title,
  body,
  action,
}: {
  icon?: ReactNode;
  title: string;
  body?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-edge2 px-6 py-14 text-center">
      {icon ? <div className="text-ink-faint">{icon}</div> : null}
      <div className="text-sm font-semibold">{title}</div>
      {body ? <div className="max-w-md text-xs leading-relaxed text-ink-dim">{body}</div> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}

export function StatCard({
  label,
  value,
  hint,
  accent,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  accent?: "green" | "sky" | "gold" | "none";
}) {
  const bar =
    accent === "green"
      ? "bg-positive"
      : accent === "sky"
        ? "bg-sky2"
        : accent === "gold" // risk-warning band: engine warnings only
          ? "bg-gold"
          : "bg-edge2";
  return (
    <Card className="relative overflow-hidden px-4 py-3.5">
      <div className={cn("absolute inset-y-0 left-0 w-0.5", bar)} />
      <div className="text-[11px] font-medium uppercase tracking-wider text-ink-faint">{label}</div>
      <div className="tnum mt-1 text-2xl font-semibold tracking-tight">{value}</div>
      {hint ? <div className="mt-0.5 text-xs text-ink-dim">{hint}</div> : null}
    </Card>
  );
}
