import { cn } from "./ui";

export function scoreColor(score: number): string {
  if (score >= 75) return "text-accent";
  if (score >= 55) return "text-gold";
  if (score >= 35) return "text-ink-dim";
  return "text-rose2";
}

export function scoreStroke(score: number): string {
  if (score >= 75) return "#34d399";
  if (score >= 55) return "#fbbf24";
  if (score >= 35) return "#8b98a9";
  return "#fb7185";
}

export function ScoreRing({ score, size = 44, label }: { score: number; size?: number; label?: string }) {
  const r = (size - 8) / 2;
  const c = 2 * Math.PI * r;
  const filled = (score / 100) * c;
  return (
    <div className="flex flex-col items-center gap-1" title={label ? `${label}: ${score}/100` : `${score}/100`}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth="4" />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={scoreStroke(score)}
          strokeWidth="4"
          strokeLinecap="round"
          strokeDasharray={`${filled} ${c - filled}`}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
        <text
          x="50%"
          y="52%"
          dominantBaseline="middle"
          textAnchor="middle"
          className="tnum"
          fill="currentColor"
          fontSize={size * 0.3}
          fontWeight={600}
        >
          {Math.round(score)}
        </text>
      </svg>
      {label ? <span className="text-[10px] uppercase tracking-wider text-ink-faint">{label}</span> : null}
    </div>
  );
}

export function ScorePill({ score }: { score: number | undefined }) {
  if (score === undefined) return <span className="text-xs text-ink-faint">—</span>;
  return (
    <span
      className={cn(
        "tnum inline-flex min-w-9 items-center justify-center rounded-md border px-1.5 py-0.5 text-xs font-semibold",
        score >= 75
          ? "border-accent/30 bg-accent/10 text-accent"
          : score >= 55
            ? "border-gold/30 bg-gold/10 text-gold"
            : score >= 35
              ? "border-edge2 bg-panel2 text-ink-dim"
              : "border-rose2/30 bg-rose2/10 text-rose2",
      )}
    >
      {Math.round(score)}
    </span>
  );
}

export function MiniBar({ value, className }: { value: number; className?: string }) {
  return (
    <div className={cn("h-1.5 w-full overflow-hidden rounded-full bg-white/8", className)}>
      <div
        className="h-full rounded-full"
        style={{ width: `${Math.min(100, Math.max(0, value))}%`, background: scoreStroke(value) }}
      />
    </div>
  );
}
