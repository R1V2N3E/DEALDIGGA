/**
 * Canonical pipeline stages + the ux-charter §1.2 stage-change guards.
 * Pure module (no db imports) so client components and tests can share it;
 * the id list mirrors PIPELINE_STAGES in src/db/schema.ts (drift is caught
 * by tests/confirm-guards.test.ts).
 */

export const STAGE_ORDER = [
  "identified",
  "researched",
  "contacted",
  "in_dialogue",
  "loi",
  "diligence",
  "closed",
  "passed",
] as const;

export type StageId = (typeof STAGE_ORDER)[number];

export const STAGE_LABELS: Record<StageId, string> = {
  identified: "Identified",
  researched: "Researched",
  contacted: "Contacted",
  in_dialogue: "In dialogue",
  loi: "LOI",
  diligence: "Diligence",
  closed: "Closed",
  passed: "Passed",
};

export type StageGuard =
  /** Trivial move — no dialog. */
  | { kind: "none" }
  /** §1.2: stage change past `contacted` — confirm with company + target. */
  | { kind: "confirm" }
  /** §1.2: move to `passed` or regress — confirm with mandatory stored reason. */
  | { kind: "confirm-reason" };

const CONTACTED_IDX = STAGE_ORDER.indexOf("contacted");

/**
 * Guard for moving a deal from `current` to `target` per the confirmation
 * matrix (ux charter §1.2). Unknown stages fall back to the strictest guard
 * that needs no reason — they should not occur.
 */
export function stageChangeGuard(current: string, target: string): StageGuard {
  if (current === target) return { kind: "none" };
  const from = STAGE_ORDER.indexOf(current as StageId);
  const to = STAGE_ORDER.indexOf(target as StageId);
  if (from < 0 || to < 0) return { kind: "confirm" };
  // Moving to passed, or any backwards move (incl. reopening a passed/closed
  // deal), requires a stored reason — it feeds calibration (framework §9.3).
  if (target === "passed" || to < from) return { kind: "confirm-reason" };
  // Forward moves stay light up to `contacted`; beyond that they confirm.
  if (to > CONTACTED_IDX) return { kind: "confirm" };
  return { kind: "none" };
}

/**
 * One line appended to a deal's notes when a guarded move stores its reason
 * (§1.2 "mandatory reason (stored)"). Notes are the v1 storage slot — the
 * schema is owned by another agent and frozen for this workstream.
 */
export function stageReasonNote(target: string, reason: string, dateIso: string): string {
  const label = STAGE_LABELS[target as StageId] ?? target;
  return `[→ ${label} · ${dateIso.slice(0, 10)}] ${reason.trim()}`;
}
