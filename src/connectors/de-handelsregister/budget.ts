/**
 * Hard request budget + serialization for the Registerportal
 * (www.handelsregister.de).
 *
 * The portal's Nutzungsordnung caps usage at 60 searches / entity retrievals
 * per hour, and the portal FAQ warns that mass automated queries can reach
 * levels constituting criminal offences (§§303a/303b StGB) — see
 * docs/german-registry-access.md. Compliance is therefore enforced twice:
 *
 *  1. politeFetch's per-host min interval of 72s (src/connectors/http.ts)
 *     mechanically bounds the host at ≤50 requests/hour, every hop included.
 *  2. This module's rolling-60-minute budget (40 units) refuses work with a
 *     typed PortalBudgetError BEFORE a request is attempted, so callers get
 *     an honest "over budget" instead of silently queueing an hour of work.
 *
 * All portal interactions additionally run under a module-level mutex: the
 * JSF session is stateful (cookies + ViewState), so requests must never
 * interleave, and serialization also keeps the throttle math exact.
 */

const WINDOW_MS = 60 * 60 * 1000;
/** Internal budget, deliberately below the documented 60/h cap. */
export const MAX_REQUESTS_PER_WINDOW = 40;

export class PortalBudgetError extends Error {
  readonly code = "portal_budget_exhausted";
  constructor(inWindow: number) {
    super(
      `de-handelsregister: hourly request budget exhausted (${inWindow}/${MAX_REQUESTS_PER_WINDOW} in the last 60 min; portal ToS cap is 60/h) — retry later`,
    );
    this.name = "PortalBudgetError";
  }
}

/** Raised on captcha/block/error pages: stop immediately, never work around. */
export class PortalBlockedError extends Error {
  readonly code = "portal_blocked";
  constructor(detail: string) {
    super(`de-handelsregister: portal refused the request (${detail}) — stopping, not retrying`);
    this.name = "PortalBlockedError";
  }
}

interface BudgetState {
  takenAt: number[];
  chain: Promise<unknown>;
}

/** Survives Next.js dev hot reloads, same pattern as the http.ts caches. */
const globalState = globalThis as unknown as { __dsHrBudget?: BudgetState };
const state: BudgetState = (globalState.__dsHrBudget ??= { takenAt: [], chain: Promise.resolve() });

function prune(now: number): void {
  state.takenAt = state.takenAt.filter((t) => now - t < WINDOW_MS);
}

/** Units consumed in the current rolling window. */
export function budgetUsed(now = Date.now()): number {
  prune(now);
  return state.takenAt.length;
}

export function budgetRemaining(now = Date.now()): number {
  return Math.max(0, MAX_REQUESTS_PER_WINDOW - budgetUsed(now));
}

/**
 * Reserve `units` portal requests from the rolling window, or throw
 * PortalBudgetError without consuming anything.
 */
export function takeBudget(units = 1, now = Date.now()): void {
  prune(now);
  if (state.takenAt.length + units > MAX_REQUESTS_PER_WINDOW) {
    throw new PortalBudgetError(state.takenAt.length);
  }
  for (let i = 0; i < units; i++) state.takenAt.push(now);
}

/** Test-only: reset the rolling window. */
export function resetBudgetForTests(): void {
  state.takenAt = [];
}

/**
 * Serialize portal work: the JSF conversation is stateful and the ToS cap is
 * per-account, so exactly one portal interaction runs at a time regardless of
 * caller concurrency (sync.ts enriches with concurrency 3).
 */
export function withPortalLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = state.chain.then(fn, fn);
  // Keep the chain alive after failures; errors still propagate to `next`.
  state.chain = next.catch(() => undefined);
  return next;
}
