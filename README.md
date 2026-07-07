# DealScout — Acquisition OS

A deal-origination platform for serial acquirers. DealScout scans **live public business
registries**, normalizes companies into one graph, scores every company on **buy-box fit**
and **likelihood-to-sell** (succession signals), and gives you the AI tooling to research,
value and approach each target — end to end, from thesis to LOI.

**Live-data-first:** there is no seeded or mock company data anywhere. The first companies
you see come straight from the registries, seconds after your first scan.

## Quick start

```bash
npm install
npm run dev
```

Open http://localhost:3000 — the dashboard offers a one-click first run: it creates a
starter buy-box and scans the live registries. No API keys required.

Optional: add an LLM key (Settings page or `.env.local`, see `.env.example`) to upgrade
dossiers, outreach letters and the analyst query parser from the deterministic fallback to
a live model.

## What it does

| Module | What you get |
| --- | --- |
| **Buy-Boxes** | Reusable acquisition theses: countries, NACE codes/industry packs, keywords, headcount, profit band (EUR), company age, owner-age threshold, max multiple, score weights |
| **Discovery** | Ranked screener over your universe with per-company Fit / Sellability / Confidence / composite scores, natural-language analyst queries, one-click pipeline add |
| **Company profile** | Registry identity, officers with ages, filed accounts (table + chart), ownership structure, website-freshness signal, explainable score breakdown with evidence per signal, per-field provenance |
| **AI workspace** | One-click acquisition dossier and personalized GDPR-aware owner letter; provider-agnostic (OpenAI / Anthropic / deterministic fallback) |
| **Deal calculator** | Price, equity check, DSCR, cash-on-cash, MOIC and IRR from profit × multiple with bank debt + seller note assumptions |
| **Pipeline** | Kanban from Identified → Closed with drag & drop and per-deal notes |
| **Watchtower** | Alerts on every scan: new matches above threshold, score changes, sync summaries |

## Live data sources (no keys, no registration)

| Source | Countries | Delivers |
| --- | --- | --- |
| [Brønnøysundregistrene](https://data.brreg.no/enhetsregisteret/api/dokumentasjon/) | 🇳🇴 NO | Search by NACE + headcount; officers **with birth dates**; filed annual accounts (revenue, EBIT, net income, balance sheet) |
| [recherche-entreprises.api.gouv.fr](https://recherche-entreprises.api.gouv.fr/docs/) | 🇫🇷 FR | Search by NAF + workforce tranche; directors **with birth dates**; INPI filed accounts (revenue, EBE, EBIT, net income) via data.economie.gouv.fr |
| [GLEIF LEI API](https://www.gleif.org/en/lei-data/gleif-api) | 🇩🇪 🇦🇹 🇨🇭 + global | Legal identity, local register number (e.g. HRB), **ownership structure** — "owned by natural persons" is a registry-confirmed owner-operator signal |
| [cvrapi.dk](https://cvrapi.dk/documentation) | 🇩🇰 DK | Best-match lookups: owners, headcount, contact data (low volume per fair-use terms) |
| Website probe | any | Homepage title, copyright year, Last-Modified — a stale site is a classic wind-down signal |

Germany/Austria/Switzerland note: the national registers (Handelsregister, Firmenbuch,
Zefix) have no open no-key APIs, so DACH coverage runs through GLEIF (~250k DE entities)
plus deep links into the national registers on every company page. The connector
interface (`src/connectors/types.ts`) is designed so paid/keyed sources (North Data,
OpenCorporates, Companies House, SEC EDGAR…) drop in as additional modules.

## Scoring model (deterministic + explainable)

Every company × buy-box gets three 0–100 group scores, combined with your thesis weights:

- **Fit** — registry status, geography, industry (NACE prefix or keyword), headcount band,
  profit band (filed accounts EUR-normalized; otherwise a labelled benchmark **estimate**
  from headcount × industry margins), revenue band, company age.
- **Sellability** — key-person age vs. your succession threshold, successor bench (youngest
  officer age), decision concentration, company maturity, ownership structure
  (natural-persons owned vs. corporate group), website staleness.
- **Confidence** — filed accounts vs. estimate, officer data with birth dates, headcount,
  classification, contact data, data freshness.

Every signal carries human-readable evidence (e.g. *“Ola Nordmann (Daglig leder) is ~65 —
at/above your 60+ succession threshold”*) — no black-box scores.

## Architecture

```
src/
  app/          Next.js App Router pages + API routes (thin handlers)
  components/   UI components (dark deal-terminal design system)
  connectors/   Registry connectors behind one interface + sync engine + persistence
  scoring/      Pure scoring + financial estimator (no I/O)
  ai/           Provider-neutral AI layer: OpenAI/Anthropic adapters + deterministic fallback
  db/           Drizzle schema, SQLite client (WAL), row<->domain mappers, queries
  lib/          Shared types (NormalizedCompany, BuyBox, ScoreSignal), valuation math, FX, NACE
drizzle/        Generated SQL migrations (applied automatically on boot)
tests/          Vitest: scoring, valuation, query parsing (synthetic fixtures only)
```

Key invariants (see `AGENTS.md`):

- All registry access goes through the Connector interface; calls are throttled, cached
  and sent with an identifying User-Agent.
- Per-field provenance (source, URL, fetchedAt) is stored for every ingested field and
  shown in the UI.
- All LLM access goes through `src/ai`; every AI feature works without any key.
- No fabricated data, ever. Estimates are computed, labelled, and carry their basis.

## Commands

```bash
npm run dev          # start the app
npm run build        # production build
npm run test         # vitest unit tests
npm run lint         # eslint
npm run typecheck    # tsc --noEmit
npm run db:generate  # regenerate migrations after schema changes
```

## Roadmap (the full platform vision)

- **More registries**: Companies House (UK, free key), SEC EDGAR (US), Belgian KBO open
  data, Zefix/Firmenbuch via commercial gateways; broker-listing aggregation so on-market
  and off-market deals compete in one funnel.
- **Watchtower 2.0**: scheduled re-scans, "owner turned 65" birthday triggers, filing-
  pattern anomaly detection, competitor-acquisition news alerts.
- **Outreach engine**: sequences, reply classification feeding back into sellability,
  letter-shop/postal API integration.
- **Roll-up radar**: fragmentation scoring by industry × region to spot consolidation plays.
- **Learning loop**: pass/reject reasons re-weight thesis scoring automatically.
- **Monetization** (SaaS): Scout (1 buy-box) / Operator (unlimited + AI) / Fund
  (multi-seat, API, data export); usage-based enrichment credits; later success-fee
  marketplace and data API.

## Fair use & compliance

Registry data is public, but outreach is regulated: prefer postal letters to the
registered address for first contact; if emailing, state your data source and honour
opt-outs (see the compliance note on every generated letter). Scores and estimates are
screening aids, not investment advice or verified financials.
