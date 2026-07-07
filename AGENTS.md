<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

# AGENTS.md — DealScout

Guidance for AI agents working in this repo. Read this fully before changing anything.

## Overview

DealScout is an M&A deal-origination platform for serial acquirers. It ingests publicly
available company data from official business registries, normalizes it into a company
graph, scores every company on buy-box fit and likelihood-to-sell (succession signals),
and presents a ranked pipeline of acquisition targets with AI research tooling. Core
domains: buy-box/thesis builder, data connectors + normalization, scoring engine,
screener UI, company profiles with AI dossiers, pipeline CRM, watchtower alerts,
valuation toolkit.

v1 is live-data-first: fewer features, but real ingestion from public registries from
day one. Shipped connectors: Norway (brreg), France (recherche-entreprises), GLEIF
(LEI, DACH coverage), Denmark (cvrapi) — chosen for open, keyless APIs. German
registers (Handelsregister/Bundesanzeiger, no open API) remain the priority target;
US/UK later. No seeded or mock company data anywhere in the product.

## Stack

- Next.js (App Router), TypeScript (strict), Tailwind CSS
- SQLite via Drizzle ORM
- Provider-agnostic AI layer with a deterministic no-key fallback; any LLM provider
  key can be dropped in via env vars later
- npm for packages and scripts

## Repo state and layout

A working v1 is delivered (connectors, scoring, AI layer, full UI, tests). Check the
actual tree before relying on this map.

```
src/
  app/           Next.js App Router: pages, layouts, API routes (mutations = API
                 routes under src/app/api/**, not server actions)
  components/    Shared UI components (ui.tsx primitives, score.tsx, sidebar, …)
  connectors/    Registry connectors (brreg, france, gleif, cvrapi) + shared
                 Connector interface, politeFetch (throttle/cache/SSRF), sync/persist
  scoring/       Fit score, likelihood-to-sell score, confidence (old model; AQ/CP/SO
                 migration is a queued roadmap item)
  ai/            Provider-agnostic AI abstraction, fallback, dossier generation
  db/            Drizzle schema, client (WAL, FK on, auto-migrate), mappers, audit
  lib/           Cross-domain types (NormalizedCompany, Provenance), format/security utils
drizzle/         Generated SQL migrations (never edit by hand)
tests/           Vitest suites and clearly synthetic fixtures (never imported from src/)
docs/            roadmap.md (work state) + the four binding charters
data/            SQLite database (gitignored)
.cursor/skills/  Agent workflows — read before re-deriving anything
```

## Commands

Check package.json scripts first; current names:

- `npm install`
- `npm run dev` — Next.js dev server, bound to 127.0.0.1 (security charter F3)
- `npm run build` — production build (`NEXT_DIST_DIR=.next-verify` to build without
  clobbering a running server's .next)
- `npm run start` — production server, bound to 127.0.0.1
- `npm run lint` — ESLint
- `npm run typecheck` — tsc --noEmit
- `npm run test` — Vitest (tests/, no live registry or LLM calls)
- `npm run db:generate` — generate Drizzle migration after schema changes
- `npm run db:migrate` — apply migrations to SQLite (also auto-applied on app boot)

## Conventions

- TypeScript strict; avoid `any` — if unavoidable, comment why.
- Real data only. Connectors call real public sources. On failure or empty results,
  return a typed error or an empty set. Never fabricate records.
- Per-field provenance is mandatory: every ingested field carries source id, source
  reference/URL, and fetchedAt; derived fields (scores) carry their inputs and a
  confidence value.
- All registry access goes through the Connector interface in src/connectors. No
  ad-hoc registry fetches from UI, API routes, or scoring.
- All LLM access goes through src/ai. No provider SDK imports anywhere else. Every AI
  feature must still work with the deterministic fallback when no key is set.
- Respect source terms of use and rate limits; throttle and cache registry calls.

## Never

- Never commit secrets or API keys. Runtime config lives in .env.local (gitignored);
  document each variable in .env.example with a placeholder.
- Never invent company data: no mock connectors, no fake seeds, no placeholder
  companies reachable from product code.
- Never bypass the connector or AI abstractions, even for a quick fix.
- Never hand-edit generated migrations or rewrite another domain's tables.

## Agent roles

Work is parallelized across these roles. Stay inside your owned paths and interact
with other domains only through their exported contracts.

Shared contract surfaces (keep changes additive and flag them in your summary):

- src/lib/types.ts — NormalizedCompany, Provenance, BuyBox, score result types
- src/connectors/types.ts — Connector interface
- src/ai/types.ts — AI provider interface
- src/db/schema.ts — Drizzle schema; add tables/columns for your own domain and
  generate a migration

### Data Connector agent

- Owns src/connectors/** and ingestion into company tables.
- Implements one module per registry (handelsregister, bundesanzeiger,
  unternehmensregister, eu-bris, ...) behind the shared Connector interface:
  fetching, parsing, rate limiting, caching, normalization into NormalizedCompany
  with per-field provenance.
- Must not touch UI, scoring logic, or the AI layer.

### Scoring agent

- Owns src/scoring/**.
- Implements fit scoring against buy-box definitions, likelihood-to-sell scoring
  from succession signals, and confidence. Pure, deterministic functions over
  NormalizedCompany + BuyBox inputs: no network, no DB access, no AI calls
  (AI-derived signals arrive as fields on the record).

### Platform/UI agent

- Owns src/app/** and src/components/**.
- Builds buy-box builder, screener, company profiles, pipeline CRM, watchtower UI,
  and API routes; wires domains together via their exported functions and the db
  layer.
- Must not fetch registries or call LLM providers directly.

### AI-layer agent

- Owns src/ai/**.
- Implements the provider-neutral AI interface, the deterministic fallback, provider
  adapters (env-configured), and dossier/research generation on top of it.
- Fallback must produce useful output from provenance-backed data alone.

### QA agent

- Owns tests/** and test configuration.
- Unit tests for scoring and normalization, contract tests for the Connector
  interface, smoke tests for API routes. Tests never hit live registries or LLM
  APIs; use synthetic fixtures under tests/ only.

## How to pick up work

1. List the tree and read package.json first; another agent may have changed things
   since your last look.
2. Keep changes inside your owned paths. Needed changes to shared contracts must be
   minimal, additive, and called out in your summary.
3. Import other domains only via their exported types/functions; never deep-import
   internals.
4. Run lint and typecheck (and tests, once present) before finishing.
5. Keep each commit scoped to one role's workstream.

## Coordination protocol

docs/roadmap.md is the single source of truth for work state: the goal, the phased
backlog, statuses, and dependencies. These rules bind every agent in this repo. They
exist to guarantee two things: development keeps moving until the goal is done, and
no token is spent on duplicate or unnecessary work.

### Driver protocol (keeps development going)

- The parent coordinator is the Driver. Only the Driver launches agents and owns
  scheduling; worker agents never spawn other agents.
- Event-driven only. Every agent completion is the scheduling trigger: on each
  completion, the Driver consults docs/roadmap.md and launches the
  highest-priority unblocked queued item. No polling loops, no timer-based
  agents — they waste tokens.
- Never leave the roadmap with zero in-flight items while unblocked queued items
  exist. If the goal is not reached, something must be running.
- Every worker agent must, as its final act, update its own roadmap row: final
  status plus a one-line result note. The roadmap is the handoff medium; an agent
  that ends without updating its row has not finished its task.
- Blocked items must name their blocker in the status cell: the blocking item id,
  the missing decision, or the exact question only the user can answer. The Driver
  escalates user-decision blockers to the user instead of guessing.

### Efficiency protocol (no duplicate work, no wasted tokens)

- Before starting, read docs/roadmap.md and confirm your item is still queued —
  not done and not in-flight elsewhere. Claim it by flipping its status to
  in-flight.
- One agent per roadmap item. Never run parallel agents on the same item.
- If you discover your task is already done, stop immediately, update the row, and
  report that — do not redo or "improve" finished work.
- Stay strictly inside the owned paths of your role (see Agent roles above).
  Everything else is another agent's workspace.
- Read existing code, docs, and skills before writing anything new. Never
  re-research settled decisions: merged charters (docs/*-charter.md) and
  docs/evaluation-framework.md are settled once merged.
- Smallest sufficient scope: implement your item's definition-of-done and nothing
  more. No drive-by refactors, no speculative features.
- Reuse the workflows in .cursor/skills/ instead of re-deriving them.
- Do not re-read large files repeatedly when a targeted search suffices.
