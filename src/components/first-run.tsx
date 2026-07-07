"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Radar, Rocket } from "lucide-react";
import { Button, Card, Spinner } from "./ui";
import type { ScanStats } from "./scan-button";

/**
 * First-run experience: creates a sensible starter buy-box via the normal
 * API, then immediately runs a live registry scan. No canned data — the
 * first companies you see come straight from the registries.
 */

const STARTER_THESIS = {
  name: "Succession-ready industrial SMEs",
  description:
    "Starter buy-box: owner-led industrial & essential-service companies in DACH/EU registries with succession pressure. Tune it in Buy-Boxes.",
  countries: ["NO", "FR", "DE", "CH", "AT", "DK"],
  naceCodes: ["43.22", "25.6", "28.2"],
  keywords: ["heizung", "sanitär", "chauffage", "plomberie", "rørlegger", "metallbau", "machining"],
  employeesMin: 10,
  employeesMax: 250,
  profitMinEur: 300_000,
  profitMaxEur: 10_000_000,
  minCompanyAgeYears: 10,
  ownerAgeMin: 55,
  maxMultiple: 5,
};

export function FirstRunSetup({ hasThesis, firstThesisId }: { hasThesis: boolean; firstThesisId?: number }) {
  const [phase, setPhase] = useState<"idle" | "creating" | "scanning" | "done" | "error">("idle");
  const [message, setMessage] = useState<string>("");
  const router = useRouter();

  async function bootstrap() {
    try {
      let thesisId = firstThesisId;
      if (!thesisId) {
        setPhase("creating");
        const res = await fetch("/api/theses", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(STARTER_THESIS),
        });
        const data = (await res.json()) as { thesis?: { id: number }; error?: string };
        if (!res.ok || !data.thesis) throw new Error(data.error ?? "Could not create buy-box");
        thesisId = data.thesis.id;
      }
      setPhase("scanning");
      setMessage("Querying Brønnøysund, recherche-entreprises, GLEIF and CVR…");
      const res = await fetch("/api/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ thesisId }),
      });
      const data = (await res.json()) as ScanStats & { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Scan failed");
      const total = Object.values(data.stats).reduce((a, s) => a + s.found, 0);
      setMessage(`Imported ${total} companies · ${data.newMatches} scored ≥70 · ${(data.durationMs / 1000).toFixed(1)}s`);
      setPhase("done");
      router.refresh();
    } catch (err) {
      setPhase("error");
      setMessage(err instanceof Error ? err.message : "Something went wrong");
    }
  }

  const busy = phase === "creating" || phase === "scanning";

  return (
    <Card className="relative overflow-hidden p-8">
      <div className="pointer-events-none absolute -right-16 -top-16 size-64 rounded-full bg-accent/5 blur-2xl" />
      <div className="max-w-xl">
        <div className="flex items-center gap-2 text-accent">
          <Rocket size={18} />
          <span className="text-[11px] font-semibold uppercase tracking-widest">First scan</span>
        </div>
        <h2 className="mt-2 text-lg font-bold tracking-tight">
          Point DealDigga at the live registries
        </h2>
        <p className="mt-1.5 text-sm leading-relaxed text-ink-dim">
          {hasThesis
            ? "Your buy-box is ready. Run the first scan to pull real companies — with officers, filed accounts and ownership signals — straight from the public registers."
            : "One click creates a starter buy-box (owner-led industrial SMEs in NO · FR · DE · CH · AT · DK, 10–250 employees, owner 55+) and runs a live scan against the public registers. Everything is editable afterwards."}
        </p>
        <div className="mt-4 flex items-center gap-3">
          <Button variant="primary" onClick={bootstrap} disabled={busy}>
            {busy ? <Spinner className="size-3.5" /> : <Radar size={14} />}
            {phase === "creating"
              ? "Creating buy-box…"
              : phase === "scanning"
                ? "Scanning live registries…"
                : hasThesis
                  ? "Run first scan"
                  : "Create buy-box & scan"}
          </Button>
          {message ? (
            <span className={`text-xs ${phase === "error" ? "text-rose2" : "text-ink-dim"}`}>{message}</span>
          ) : null}
        </div>
        <p className="mt-4 text-[11px] leading-relaxed text-ink-faint">
          Live sources: Brønnøysundregistrene (NO) · recherche-entreprises + INPI accounts (FR) · GLEIF LEI
          (DACH/global) · CVR via cvrapi.dk (DK). At production caps a scan takes a few minutes; enrichment
          continues in the background.
        </p>
      </div>
    </Card>
  );
}
