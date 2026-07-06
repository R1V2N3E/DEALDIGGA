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
day one. Connector priority: DACH/EU first (German Handelsregister, Bundesanzeiger/
Unternehmensregister, EU business registers), US/UK later. No seeded or mock company
data anywhere in the product.

## Stack

- Next.js (App Router), TypeScript (strict), Tailwind CSS
- SQLite via Drizzle ORM
- Provider-agnostic AI layer with a deterministic no-key fallback; any LLM provider
  key can be dropped in via env vars later
- npm for packages and scripts

## Repo state and layout

The repo is freshly initialized and may be mid-scaffold. Check the actual tree before
relying on this map; where the tree is still empty, this layout is the agreed plan.

```
src/
  app/           Next.js App Router: pages, layouts, API routes
  components/    Shared UI components
  connectors/    Registry connectors, one directory per source + shared interface
  scoring/       Fit score, likelihood-to-sell score, confidence
  ai/            Provider-agnostic AI abstraction, fallback, dossier generation
  db/            Drizzle schema, client, migration helpers
  lib/           Cross-domain types (NormalizedCompany, Provenance) and utilities
drizzle/         Generated SQL migrations (never edit by hand)
tests/           Test code and clearly synthetic fixtures (never imported from src/)
```

## Commands

Check package.json scripts first; agreed names:

- `npm install`
- `npm run dev` — start Next.js dev server
- `npm run build` — production build
- `npm run lint` — ESLint
- `npm run typecheck` — tsc --noEmit
- `npm run db:generate` — generate Drizzle migration after schema changes
- `npm run db:migrate` — apply migrations to SQLite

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
