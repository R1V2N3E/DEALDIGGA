/**
 * Profile loading state (ux charter U6/§6.1): skeleton blocks dimensionally
 * matching the loaded layout — header, data-health strip, score panel and
 * side cards — so data arrival causes no layout shift.
 */
function Block({ className }: { className?: string }) {
  return <div className={`animate-pulse rounded-xl border border-edge bg-panel/80 ${className ?? ""}`} />;
}

export default function CompanyLoading() {
  return (
    <div className="mx-auto max-w-7xl" aria-busy="true" aria-label="Loading company profile">
      <div className="h-4 w-28 animate-pulse rounded bg-panel2" />
      <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-2">
          <div className="h-8 w-72 animate-pulse rounded bg-panel2" />
          <div className="h-4 w-96 animate-pulse rounded bg-panel2" />
          <div className="h-4 w-64 animate-pulse rounded bg-panel2" />
        </div>
        <div className="flex gap-2">
          <div className="h-8 w-28 animate-pulse rounded-md bg-panel2" />
          <div className="h-8 w-36 animate-pulse rounded-md bg-panel2" />
        </div>
      </div>
      <div className="mt-4">
        <Block className="h-16" />
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <div className="flex flex-col gap-4 lg:col-span-2">
          <Block className="h-96" />
          <Block className="h-64" />
          <Block className="h-52" />
        </div>
        <div className="flex flex-col gap-4">
          <Block className="h-48" />
          <Block className="h-80" />
          <Block className="h-72" />
        </div>
      </div>
    </div>
  );
}
