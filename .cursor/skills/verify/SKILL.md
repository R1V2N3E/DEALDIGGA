---
name: verify
description: >-
  The DealDigga verification loop — exact install, migrate, lint, typecheck,
  test, and build commands in order, plus what must pass before work is
  declared done. Use before finishing any task in this repo, when asked to
  verify or check work, or after changes to confirm nothing is broken.
---

# Verify Work

Run from the repo root before declaring any change done. package.json scripts are the source of truth — check them first.

## The loop

1. `npm install` — only if dependencies changed or `node_modules` is missing.
2. If `src/db/schema.ts` changed: `npm run db:generate`, read the generated SQL in `drizzle/`, then `npm run db:migrate` (migrations also auto-apply on next app boot).
3. `npm run lint`
4. `npm run typecheck`
5. `npm run test` — vitest over `tests/`. Tests must not hit live registries or LLM APIs.
6. `npm run build` — required when you touched anything under `src/app/**`, routing, or project config; typecheck + tests suffice for pure-function changes. If a production server is running from `.next` (port 3100), build to a separate dir instead of clobbering it: `NEXT_DIST_DIR=.next-verify npm run build` (supported via next.config.ts; `.next-verify/` is gitignored).
7. If dependencies changed: `npm audit` — high/critical findings block merge unless a dated exception with rationale is recorded (security charter §7.2).

Fix and rerun until clean. Report failures honestly with the actual output; never declare done with a failing step.

## UI smoke test

For UI changes, also check the running app. Look for an existing dev server in the open terminals first — other agents work in this repo concurrently and ports may be taken. Otherwise `npm run dev`, load the affected route, and watch the server console for errors.

## Done means

- Lint and typecheck clean; tests green once present; build passes when UI, routes, or config changed.
- Migration generated and applied for any schema change.
- No live-registry or LLM calls introduced into tests.
- Changes stayed inside your role's owned paths; any change to shared contracts (`src/lib/types.ts`, `src/connectors/types.ts`, `src/ai/types.ts`, `src/db/schema.ts`) is additive and called out in your summary.

## Repo reality (verified 2026-07)

package.json ships all agreed scripts: `dev`, `build`, `start`, `lint`, `typecheck`, `test`, `db:generate`, `db:migrate`. `dev` and `start` bind to 127.0.0.1 (`-H 127.0.0.1`, security charter F3) — keep that flag. If package.json ever disagrees with this list, package.json wins — note the discrepancy in your summary.
