---
name: ui-feature
description: >-
  Conventions for building DealDigga UI features with Next.js App Router,
  TypeScript, and Tailwind — component organization, data fetching through the
  domain layers, provenance and score-evidence display, screener and pipeline
  patterns. Use when creating or modifying pages, layouts, components, or API
  routes under src/app or src/components.
---

# Build a UI Feature

UI code lives in `src/app/**` (routes, layouts, API routes) and `src/components/**` (shared components). The UI never fetches registries and never imports LLM SDKs — it consumes `src/connectors`, `src/scoring`, and `src/ai` through their exported functions and the db layer.

## App Router patterns

- Server Components by default. Add `"use client"` only for interactivity: filters, forms, expandable rows, charts.
- Fetch data in Server Components or route handlers through the db layer and domain exports. Nothing a server component can render should be fetched client-side.
- Client-triggered mutations go through route handlers under `src/app/api/<name>/route.ts` or server actions — pick one mechanism per feature, do not mix.
- Add `loading.tsx` and `error.tsx` to route segments with slow queries (screener over large tables).
- Screener filter and sort state lives in URL searchParams (shareable, back-button-safe), not client state.

## Component organization

- Reused across routes: `src/components/`.
- Route-private: colocate under the route folder in `_components/`.
- Type props with the shared types from `src/lib/types.ts`; never redeclare company or score shapes locally.

## Tailwind

- Tailwind v4, CSS-first: no tailwind.config file. Raw token values live on `:root` (dark default) with `[data-theme="light"]` overrides in `src/app/globals.css`, mapped to utilities via `@theme inline` (ux charter §4.1). Add new tokens there, not as one-off values.
- Utility classes in JSX; no inline style objects, no CSS modules.
- Repeated patterns become components, not `@apply` blocks.
- Stay on the theme's spacing/color scale; no arbitrary values like `w-[347px]` unless matching an external constraint.

## DealDigga display rules

- Every displayed company field must be able to reveal its provenance (source + fetchedAt), e.g. via tooltip or detail popover. Pass provenance alongside values through props; do not strip it in intermediate layers.
- Scores always render with confidence next to them and their evidence reachable (expandable breakdown).
- Empty states are real: "No companies ingested yet — run a connector." Never render placeholder or sample company data.
- Registry data lags by design; show fetchedAt and report dates rather than implying real-time freshness.

## Repo reality (verified 2026-07)

- Mutation pattern: API route handlers under `src/app/api/**/route.ts` called with client `fetch()`. Server actions are not used — do not introduce them. Every mutating handler (POST/PATCH/DELETE) starts with `requireSameOrigin(req)` from `src/lib/security.ts`.
- Shared primitives exist — reuse them: `src/components/ui.tsx` (Button, Card, CardHeader, Badge, Input, Select, Label, Spinner, EmptyState, StatCard), `src/components/score.tsx` (ScoreRing, ScorePill, MiniBar, scoreColor), plus `sidebar.tsx`, `company-panels.tsx`, `scan-button.tsx`, `first-run.tsx`.
- Formatting/number helpers live in `src/lib/format.ts` (formatMoney, formatDate, ageFromBirthYear, countryFlag); numeric cells take the `tnum` class.
- Pages reading the db declare `export const dynamic = "force-dynamic"`.
