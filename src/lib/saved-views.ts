import { z } from "zod";
import { screenerParamIssues } from "./screener-params";

/**
 * Saved-view boundary contract (ux charter §3 S7, roadmap R-03b).
 * Zod schemas validate API payloads; the state string is checked against
 * the canonical screener-params codec: junk values a tolerant parse would
 * silently drop are rejected (the view would not reproduce what the user
 * saved), while params unknown to this version pass through untouched
 * (S6 forward-compat). Server-side module — the wire type (SavedViewDto)
 * and client helpers live in screener-params.ts so client bundles never
 * pull in zod.
 */

export const SAVED_VIEW_NAME_MAX = 60;
export const SAVED_VIEW_STATE_MAX = 2048;

const savedViewName = z
  .string()
  .trim()
  .min(1, "name: a view needs a non-empty name")
  .max(SAVED_VIEW_NAME_MAX, `name: at most ${SAVED_VIEW_NAME_MAX} characters`);

const savedViewState = z
  .string()
  .max(SAVED_VIEW_STATE_MAX, `state: at most ${SAVED_VIEW_STATE_MAX} characters`)
  .superRefine((value, ctx) => {
    for (const issue of screenerParamIssues(new URLSearchParams(value))) {
      ctx.addIssue({ code: "custom", message: `state: ${issue}` });
    }
  });

export const createSavedViewInput = z.object({
  name: savedViewName,
  /** Serialized screener URL state; thesis scope is derived from it. */
  state: savedViewState,
});

export const patchSavedViewInput = z
  .object({
    name: savedViewName.optional(),
    state: savedViewState.optional(),
    isDefault: z.boolean().optional(),
  })
  .refine((p) => p.name !== undefined || p.state !== undefined || p.isDefault !== undefined, {
    message: "nothing to update — provide name, state or isDefault",
  });

export type CreateSavedViewInput = z.infer<typeof createSavedViewInput>;
export type PatchSavedViewInput = z.infer<typeof patchSavedViewInput>;

/** First human-readable message of a failed parse (route 400 bodies). */
export function firstIssue(error: z.ZodError): string {
  return error.issues[0]?.message ?? "invalid payload";
}
