"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Radar } from "lucide-react";
import { Button, Spinner } from "./ui";

export interface ScanStats {
  stats: Record<string, { found: number; created: number; enriched: number; warnings: string[] }>;
  scored: number;
  newMatches: number;
  durationMs: number;
}

export function ScanButton({
  thesisId,
  label = "Scan now",
  variant = "primary",
  onDone,
}: {
  thesisId: number;
  label?: string;
  variant?: "primary" | "outline";
  onDone?: (stats: ScanStats) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();

  async function run() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ thesisId }),
      });
      const data = (await res.json()) as ScanStats & { error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      onDone?.(data);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Scan failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex items-center gap-2">
      <Button variant={variant} onClick={run} disabled={busy}>
        {busy ? <Spinner className="size-3.5" /> : <Radar size={14} />}
        {busy ? "Scanning registries…" : label}
      </Button>
      {error ? <span className="text-xs text-rose2">{error}</span> : null}
    </span>
  );
}
