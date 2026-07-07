---
name: add-data-connector
description: >-
  Step-by-step workflow for adding a new public business-registry connector to
  DealScout — fetching, parsing, rate limiting, per-field provenance, entity
  resolution into the company graph, and safe live testing. Use when
  implementing or modifying anything under src/connectors, adding a registry
  source such as Handelsregister, Bundesanzeiger, Unternehmensregister, or an
  EU business register, or working on company data ingestion.
---

# Add a Data Connector

Connectors are the only code allowed to fetch external registry data. One directory per source under `src/connectors/<source-id>/`, all implementing the shared Connector interface in `src/connectors/types.ts`.

## Workflow

Copy this checklist and work through it:

```
- [ ] 1. Research the source
- [ ] 2. Define source id and skeleton
- [ ] 3. Implement fetch with politeness controls
- [ ] 4. Parse into source-shaped types
- [ ] 5. Normalize with per-field provenance
- [ ] 6. Resolve entities before insert
- [ ] 7. Return typed errors, never fabricate
- [ ] 8. Test: fixtures + one manual live probe
- [ ] 9. Register and document
```

### 1. Research the source

Before writing code, establish: the official access path (documented API > structured download > HTML parsing as last resort), auth requirements, terms of use, and published rate limits. Record findings in a comment block at the top of the connector module. If the source forbids automated access, stop and flag it — do not scrape anyway.

### 2. Source id and skeleton

- `sourceId`: stable kebab-case, registered in the `SourceId` union in `src/lib/types.ts`. Shipped ids: `brreg`, `recherche-entreprises`, `gleif`, `cvrapi`, `websignal`. Prefer a country prefix for future national registers (e.g. `de-handelsregister`).
- Files: `src/connectors/<source-id>/index.ts` implementing the Connector interface; split into `fetch.ts`, `parse.ts`, `normalize.ts` as the module grows.
- Do not modify `src/connectors/types.ts` unless the change is additive, and flag any change in your summary.

### 3. Fetch with politeness controls

All fetching goes through the shared `politeFetch`/`politeJson` in `src/connectors/http.ts` — never raw `fetch`. It provides:

- Per-host throttle: default max 1 request/second; a documented higher allowance goes into its `HOST_MIN_INTERVAL_MS` override map with the source's published limit in a comment (e.g. recherche-entreprises documents 7 req/s). This is the security charter §5.5/F6 policy.
- Host allowlist: every connector declares its base hosts in a `HOSTS` constant and passes `allowedHosts` on each call. Arbitrary/registry-supplied URLs (website probes) use `publicWeb: true` instead, which DNS-resolves and blocks private/loopback/metadata ranges and re-validates on redirects (SSRF guard, charter §5.3).
- Identifying User-Agent, in-memory TTL cache, timeouts, and a stream-level response size cap (`maxBodyBytes`).
- Not provided (add per-connector if a source needs it): automatic 429/5xx retry with backoff — give up after ~3 attempts and return a typed error.
- Credentials and endpoints via env vars only; add each to `.env.example` with a placeholder.
- GDPR minimization at normalization: officer birth dates truncate to `birthYear` (use `birthYearFrom` from `src/lib/format.ts`) — the `Officer` type carries no fuller granularity.

### 4–5. Parse, then normalize with provenance

Keep parsing (source-shaped types) separate from normalization (`NormalizedCompany`). Attach provenance to every normalized field: `sourceId`, a source reference a human could open (URL or document id), and `fetchedAt`. A field you cannot back with a source reference must be omitted, not guessed. Missing data is normal — leave fields undefined and let scoring handle absence via confidence.

### 6. Entity resolution

Match against existing companies before inserting, in priority order:

1. Registry number + issuing court/jurisdiction, exact — e.g. `HRB 12345 / Amtsgericht München`.
2. Normalized legal name (strip legal-form suffix, casing, punctuation) + address.
3. Fuzzy name match — never auto-merge; store as a review-flagged candidate.

On merge, update field-by-field: prefer fresher `fetchedAt`, but never overwrite a field sourced from the issuing registry with one from an aggregator.

### 7. Errors

Return typed errors or empty result sets. Never fabricate records, never return placeholder companies, never fall back to mock data.

### 8. Testing

- Unit tests with synthetic fixtures under `tests/` covering parse, normalize, and provenance completeness (every emitted field has provenance). Automated tests must never hit the live source.
- Live probe: one manual, one-off invocation (script or REPL) querying 1–3 well-known companies at low rate; inspect output by hand. Do this once before declaring the connector done; never commit live calls into tests.

### 9. Register and document

Export the connector from the connector index so ingestion can discover it, and document new env vars in `.env.example`.

## Repo reality (verified 2026-07)

- Connector interface (`src/connectors/types.ts`): `{ id, name, description, searchCountries, capabilities, docsUrl, health(), search(query), enrich?(company) }` over `ConnectorSearchQuery`/`ConnectorSearchResult`.
- Shared throttle/cache/SSRF utility exists: `src/connectors/http.ts` (see §3) — reuse it.
- Register new connectors in the `CONNECTORS` array in `src/connectors/index.ts`. Ingestion entry points: `src/connectors/sync.ts` (`runScan`, `enrichCompany`, `processEnrichmentQueue`) writing through `src/connectors/persist.ts` (`persistCompany` — entity resolution + per-field provenance in `companies.prov_json`; `persistWebScan` — website facts).
- Website enrichment (P1-05) is a first-class step, not a connector: `src/connectors/webscan.ts` runs a robots-aware polite mini-crawl (homepage + ≤5 keyword-selected subpages, `publicWeb` SSRF guard, 7-day TTL) and `src/connectors/webscan-extract.ts` holds the deterministic multi-language extractors. Facts land in the `web_signals` table (one row per company × fact key) with `{url, snippet}[]` evidence JSON — the grounding contract; scoring consumes them via `NormalizedCompany.webFacts`. Missing website URLs are derived from registry contact e-mail domains (`websiteFromEmail`, generic mail providers excluded) and persisted only after a successful fetch.
- Deeper-filing enrichment pattern: the FR connector's `enrich` pulls the official INPI/BCE ratio dataset (equity ratio, BFR, DSO/DIO/DPO, CAF/CA) into dedicated nullable `financials` ratio columns. brreg's accounts endpoint returns ONLY the latest year (probed 2026-07) — multi-year NO trends need the Regnskapsregisteret bulk files (future work).
- The enrichment queue consumer (`processEnrichmentQueue`) drains `scores.status = "enrich"` rows highest-DC-first (webscan-due companies prioritized), re-scores, and raises a `new_match` alert when a company crosses into `ranked`. `runScan` drains a batch of 8 per scan. Step order per company (P1-06): connector `enrich` first (may discover a website), then webscan on the RELOADED row, then patent scan — so discoveries feed the same pass.
- Patent source access reality (probed 2026-07): EPO OPS requires a registered key (anonymous → 403); Espacenet's public UI ToS forbids automated querying; Patentstyret's API hosts answer 502; DKPTO/INPI publish no open keyless API. The working keyless source is the **EPO Linked Open Data SPARQL endpoint** (`https://data.epo.org/linked-data/query`, Jena Fuseki). Query recipe: Lucene full-text via `?vc text:query (vcard:fn "\"<phrase>\"")` — the index is ASCII-folded, so fold diacritics first ("lonevåg" finds nothing, "lonevag" does); applicant country lives at `?vc vcard:hasAddress/patent:countryCode`; publications hang off `?pub patent:applicantVC ?vc` with `patent:application`/`applicationNumber`, `publicationKind` (B* kinds = granted), `titleOfInvention` (lang-tagged), `classificationIPCInventive`; GROUP BY (vCard, application) so name+country come from the same vCard. Coverage limits accepted: EP publications only (national-only filings invisible — that's why observed absence scores at the floor with a REDUCED confidence base) and no citation/legal-status data (so `so.tech.patent_quality` stays not-yet-collected).
- Patent scan is a first-class step like webscan, not a Connector: `src/connectors/patentscan.ts` (1 SPARQL GET per company, 24h TTL) → conservative entity matching in `src/lib/entity-match.ts` (EXACT normalized-name + country equality; legal forms stripped from both ends; generic/short names refused entirely so they stay UNKNOWN, never "observed absence") → `persistPatentScan` into the `patents` table + `companies.patents_scanned_at`. Only conclusive (ok) scans are persisted; a recorded scan with zero rows is an observed absence.
- FR website discovery (P1-06): recherche-entreprises carries no website/e-mail fields; the official open path is the **ADEME RGE directory** (`data.ademe.fr` data-fair API, dataset `liste-des-entreprises-rge-2`, keyless) — `site_internet`/`email` keyed by SIRET, matched by SIREN prefix (government identifier, no name heuristics). Filter out directory-profile URLs (qualit-enr.org etc.) and social hosts before storing; store e-mail only when its domain can derive a website (generic mailbox providers stay out — GDPR minimization). Attempt bookkeeping in `companies.website_lookup_at`. Coverage is limited to RGE-certified companies (energy-renovation trades — high overlap with NAF 43.x cohorts).
- Derived signals without a fetch: `src/db/cohort.ts` computes NACE-division × country cohort stats from already-ingested rows at bundle-load time (an observed LOWER BOUND — ingest is capped per scan); `aq.mkt.fragmentation` scores it conservatively with the `derived` confidence base (0.5).
- German register (P3-02b, `src/connectors/de-handelsregister/`): no API — the connector drives the portal's JSF search (session cookies + ViewState, POSTs serialized by a module mutex) and downloads the free structured SI (XJustiz `nachricht.reg.0400003` XML). Politeness is EXISTENTIAL (ToS 60/h, portal FAQ threatens §§303a/b StGB): 72s host interval in `http.ts` + rolling-hour budget of 40 in `budget.ts` (`takeBudget` throws `PortalBudgetError`; block/captcha pages throw `PortalBlockedError` — stop, never retry around) + `sync.ts` caps DE enrichment at 4/scan and 2/queue-batch so one slow source can't starve the queue. Parsing is conservative: only known XJustiz code-list entries (courts/roles/legal forms/status in `codes.ts`) are mapped; officers carry birth YEARS only (charter §7.3.2). Registry key `DE:<courtCode>:<TYPE><number>`. Financials are absent by design (memo docs/german-registry-access.md) — the estimation ladder covers them. GLEIF-only DE stubs get upgraded (LEI:… → DE:…) by `backfill.ts` under refusal-first entity matching; `persist.ts` protects issuing-registry fields from aggregator overwrite.
