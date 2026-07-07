"use client";

import type { ReactNode } from "react";
import { Sparkles } from "lucide-react";
import { openAssistant, type OpenAssistantDetail } from "@/lib/assistant";
import { cn } from "../ui";

/**
 * Inline AI affordance (R-09 DoD 3): a small trigger that opens the
 * assistant panel pre-seeded with a prompt (+ the panel attaches page
 * context itself). No AI logic lives here — components stay dumb.
 */
export function AskAiButton({
  prompt,
  children,
  send = true,
  mode,
  className,
  title,
}: {
  prompt: string;
  children: ReactNode;
  /** false = only pre-fill the composer instead of sending immediately. */
  send?: boolean;
  mode?: OpenAssistantDetail["mode"];
  className?: string;
  title?: string;
}) {
  return (
    <button
      type="button"
      title={title ?? "Ask the AI assistant"}
      className={cn(
        "inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-accent outline-offset-2 hover:bg-accent/10 focus-visible:outline focus-visible:outline-accent",
        className,
      )}
      onClick={() => openAssistant({ prompt, send, mode })}
    >
      <Sparkles size={11} aria-hidden />
      {children}
    </button>
  );
}
