"use client";

import { AlertTriangle } from "lucide-react";
import { Button, EmptyState } from "@/components/ui";

/** Route-level error state (U4): why it broke + one concrete next action. */
export default function ScreenerError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="mx-auto max-w-2xl pt-16">
      <EmptyState
        icon={<AlertTriangle size={20} aria-hidden />}
        title="The screener failed to load"
        body={
          <>
            {error.message || "An unexpected error occurred while querying the company universe."}
            {error.digest ? <span className="mt-1 block font-mono text-[10px]">ref {error.digest}</span> : null}
          </>
        }
        action={
          <Button variant="primary" onClick={reset}>
            Try again
          </Button>
        }
      />
    </div>
  );
}
