/**
 * Screener loading state (U6): dimensionally faithful skeleton — toolbar,
 * filter rail and fixed-height table rows — so data arrival shifts nothing.
 */
export default function ScreenerLoading() {
  return (
    <div className="flex h-[calc(100vh-3rem)] flex-col gap-3" aria-busy="true" aria-label="Loading screener">
      <div className="flex items-center gap-2">
        <div className="mr-2">
          <div className="h-7 w-32 animate-pulse rounded-md bg-panel2" />
          <div className="mt-1 h-3.5 w-40 animate-pulse rounded-sm bg-panel2" />
        </div>
        <div className="h-8 w-56 animate-pulse rounded-md bg-panel2" />
        <div className="h-8 w-72 animate-pulse rounded-md bg-panel2" />
        <div className="h-8 flex-1 animate-pulse rounded-md bg-panel2 md:max-w-64" />
      </div>
      <div className="h-8 w-full max-w-xl animate-pulse rounded-md bg-panel2" />
      <div className="flex min-h-0 flex-1 gap-3">
        <aside className="hidden w-60 shrink-0 rounded-xl border border-edge bg-panel lg:block" />
        <div className="min-w-0 flex-1 overflow-hidden rounded-xl border border-edge bg-panel">
          <div className="h-9 border-b border-edge bg-panel2" />
          {Array.from({ length: 14 }, (_, i) => (
            <div key={i} className="flex h-10 items-center gap-6 border-b border-edge px-4">
              <span className="size-3.5 animate-pulse rounded-sm bg-panel2" />
              <span className="h-3 w-56 animate-pulse rounded-sm bg-panel2" />
              <span className="h-3 w-16 animate-pulse rounded-sm bg-panel2" />
              <span className="h-3 w-24 animate-pulse rounded-sm bg-panel2" />
              <span className="h-3 w-20 animate-pulse rounded-sm bg-panel2" />
              <span className="hidden h-3 w-32 animate-pulse rounded-sm bg-panel2 md:block" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
