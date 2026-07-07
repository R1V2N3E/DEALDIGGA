# DealScout Roadmap

| | |
|---|---|
| Status | Living document — single source of truth for all work state |
| Date | 2026-07-07 |
| Branch | cursor/agents-md |
| Maintained by | Driver (parent coordinator) + every worker agent (its own row) |
| Rules | AGENTS.md § Coordination protocol |

## Goal

A fully working v1 platform where the user can define a buy-box, see live-ingested
DACH/EU companies ranked by an evidence-backed DealScore, open company profiles with
grounded AI dossiers, manage a deal pipeline, and receive watchtower alerts — UI/UX
per docs/ux-design-charter.md, AI behavior per docs/ai-quality-charter.md, security
per docs/security-charter.md, scoring per docs/evaluation-framework.md.

## Reading and updating this table

- status is one of `done`, `in-flight`, `queued`, `blocked`. Result and blocker
  notes go in parentheses inside the status cell.
- Priority is reading order: phases are strictly ordered; within a phase, items are
  listed highest-priority first.
- owner-role uses the code roles from AGENTS.md (connector, scoring, platform-ui,
  ai-layer, qa) plus: docs (specs/charters), research, driver (parent coordinator),
  user (human decision required).
- depends-on lists item ids that must be `done` before the item may start.
- Every definition-of-done implicitly includes the verify loop
  (.cursor/skills/verify) passing; QA coverage rides with each item.
- Claim an item by setting it `in-flight`; as your final act, set its final status
  plus a one-line note. Full rules live in AGENTS.md § Coordination protocol.

## Snapshot (update when statuses change)

- In-flight: F-05 naming.
- P3-02 German access-path research is done (2026-07-07): decision memo at
  docs/german-registry-access.md — free portal connector (P3-02b, queued,
  unblocked) + paid-financials user decision (P3-02c, blocked on user).
- R-01 + R-02 are done (2026-07-07, one platform-ui agent): global command
  palette + keyboard map and the canonical confirmation matrix are live; see
  their rows for scope notes.
- F-09 reconciliation is done (2026-07-07): docs/skills synced to the real tree,
  security-charter §9.1 must-haves implemented, UX mechanical conformance applied,
  delivered P1/P2 scope marked below, deltas filed as rows R-01..R-07.
- P1-02 scoring migration is done (2026-07-07). R-01..R-06 are unblocked and
  parallelizable; R-07 is trigger-bound. R-04's evidence UI can now consume the
  stored result_json evidence tree directly.
- R-04 provenance + evidence UI is done (2026-07-07): SourceTag rolled out
  across the profile, evidence explorer renders stored result_json
  (dimension → pillar → factor → §7.5 detail), web-signal snippets + data-health
  strip live; unknown future evidence/provenance kinds render generically.
- R-05 light theme + toggle is done (2026-07-07): light token values completed
  to the charter's AA bar (documented §4.4 deviations in globals.css), theme
  toggle in Settings → Appearance + palette action, settings-KV persistence
  with no-flash boot; token parity/purity/contrast now enforced by tests.
- R-03b saved views is done (2026-07-07): per-thesis named views over the S6
  URL state (saved_views table, migration 0009 — live db migrates on next
  boot), toolbar menu with active/dirty indicator + default-per-thesis,
  palette jump group; zod is now a direct dependency.
- F-10 rename waits on F-05 + user pick; F-11 commit wave 2 is user-initiated.

## Phase 0 — Foundations (specs, scaffold, coordination)

| id | workstream | status | owner-role | depends-on | definition-of-done |
|---|---|---|---|---|---|
| F-01 | AGENTS.md agent roles + conventions | done (commit 587fce2) | docs | — | Roles, owned paths, stack, and conventions defined and committed on cursor/agents-md |
| F-02 | Project skills | done (six skills) | docs | — | .cursor/skills/ contains add-data-connector, db-schema-change, scoring-engine-change, ui-feature, verify, ma-domain |
| F-03 | Evaluation framework | done (v1.0-draft) | docs | — | docs/evaluation-framework.md: ~50-factor taxonomy; AcquisitionQuality 0.40 / CloseProbability 0.30 / StandOutQuality 0.30, DataConfidence as multiplier |
| F-04 | Platform scaffold | done (delivered working v1, not just skeleton: 4 live connectors NO/FR/GLEIF/DK with provenance, deterministic scoring + estimator, AI layer with no-key fallback, screener/profile/pipeline/watchtower/settings UI, 16 unit tests, e2e-tested against live registries; lint+typecheck+build clean; overlaps P1/P2 rows — reconcile in F-09) | platform-ui | — | Full Next.js app skeleton: app boots, Drizzle schema + migrations apply, Connector interface stubbed, initial UI shell renders |
| F-05 | Product naming research | in-flight (agent running) | research | — | Shortlist of available names delivered to user ("DealScout" collides); rename queued behind the pick |
| F-06 | AI-quality charter | done (v1.0 merged) | docs | — | docs/ai-quality-charter.md: AI grounding and eval rules binding for src/ai and all AI surfaces |
| F-07 | UX design charter | done (v1.0 merged) | docs | — | docs/ux-design-charter.md: IA, screener spec, design tokens, per-PR UX checklist |
| F-08 | Security charter | done (v1.0 merged) | docs | — | docs/security-charter.md: data classification, connector SSRF, prompt injection, GDPR, export gating |
| F-09 | Reconciliation pass | done (2026-07-07: skills/AGENTS.md synced; security §9.1 gaps implemented — SSRF guard, birth-year minimization + migrations, audit_log, same-origin checks, security headers, AI egress gate; UX theming/tokens/warm-color/formatting fixes; P1/P2 truth-up + R-01..R-07 filed; verify loop green) | driver + docs | F-04, F-06, F-07, F-08 | AGENTS.md + skills commands/paths synced to the real tree; scaffolded UI audited against UX charter; security-charter repo fixes applied (.gitignore etc.); all "verify against repo" notes in skills resolved |
| F-10 | Project rename | queued | user + driver | F-05 | User picks a name from the shortlist; repo, package.json, branding, and docs renamed consistently |
| F-11 | Commit wave 2 | queued (user-initiated) | user + driver | F-09 | Working tree committed in role-scoped commits |

## Phase 1 — Core loop: ingest → score → screen

All phase-1 items unblock on F-09 and may then run in parallel, one agent per item.

| id | workstream | status | owner-role | depends-on | definition-of-done |
|---|---|---|---|---|---|
| P1-01 | First live connector end-to-end | done (delivered in F-04 as four live connectors — brreg NO, recherche-entreprises FR, gleif, cvrapi DK — with per-field provenance, per-host throttle, cache, entity resolution; German registers have no open API, German connector remains P3-02 scope) | connector | F-09 | ~~German~~ live registry ingestion → normalized company records with per-field provenance persisted; rate-limited and cached; zero mock data (per .cursor/skills/add-data-connector) |
| P1-02 | Scoring model migration to AQ/CP/SO/DC per framework §1.4 | done (2026-07-07: signal registry + roll-up shipped in src/scoring — computeDealScore with screens/gates/caps, §7.5 evidence on every factor, DC multiplier + D1/S1 routing; scores schema extended additively (migrations 0004–0006, verified on temp DB copy), sync/API/AI/UI cut over, old model retired; 34 tests green incl. rank-regression + AI golden set; verify loop green. Note: registry-only data yields DC ≈0.25 so real companies land in the enrich queue, not ranked — by design per D1; DC rises as enrichment sources land) | scoring | F-09 | Implements docs/evaluation-framework.md: signal registry, evidence trail on every score, DealScore roll-up (AQ/CP/SO with DataConfidence multiplier); pure and deterministic; old model retired from UI |
| P1-03 | Screener UI v1 | done (delivered in F-04: ranked discovery table with filters, sort, NL analyst query, empty states; charter §3 deltas — DataTable/FilterRail/saved views/keyboard — filed as R-03/R-01) | platform-ui | F-09 | Per UX charter: ranked company table, faceted filters, saved views; displays evidence-backed score for live-ingested companies |
| P1-04 | Buy-box / thesis builder | done (delivered in F-04: thesis CRUD with weights/gates, industry packs, NL prefill; wired as scoring input) | platform-ui | F-09 | CRUD for buy-box definitions, wired in as scoring inputs |
| P1-05 | Enrichment signals to activate ranking (P1-02 follow-up) | done (webscan enrichment: robots-aware polite crawler + 16 deterministic evidence-backed extractors feeding 12 new-live factors incl. all of AQ-durability and 6 SO factors; FR INPI/BCE filed-ratio depth → cash-conversion/working-capital/leverage factors; enrichment queue consumer in sync (webscan-priority, alerts on rank crossings); acceptance on real data (temp copy, 72 queue slots): DC median 0.09→0.22, max 0.26→0.36, first company ranked (AERON AS), 3 → stand_out_fail, ~9 honest gate disqualifications; 21 companies now in the 0.30–0.35 DC band — next yield: EPO patents (SO.tech) + registry-cohort fragmentation (AQ.mkt) tip the 0.33–0.34 cluster; FR needs website discovery before SO coverage can move; brreg regnskap API is latest-year-only (probed). 105 tests green, verify loop green) | connector + scoring | P1-02 | Real enrichment sources (website/publicWeb, deeper filings, GLEIF relationships) raise per-factor confidence and fill factor gaps so real companies cross DC ≥ 0.35 into ranked; enrichment queue consumer wired into sync; provenance + freshness on every stored datum; before/after DC distribution measured on the real 120 |
| P1-07 | Finish line: deploy current build, scale ingestion, scheduled operations | done-partial (agent aborted mid-item; truth-up 2026-07-07 by P1-08: verifiably delivered — 3100 deployed on its tree at the time (journal 0009, saved views incl.), universe 120 → ~1,800 real companies in one 43-min polite cycle, auto-scan scheduler (24h default, KV lease, audit-logged) + `npm run scan` + Settings ops surfaces; NOT delivered — dashboard daily-loop tuning, final verify on the post-P3-02b tree, redeploy with the German connector. Remaining tail absorbed into P1-08) | driver + connector + platform-ui | P1-02, P1-06 | Live 3100 serves the current tree against the real db (backup first, migrations applied cleanly, routes verified); per-scan ingest caps + enrichment batches raised to production values inside documented per-host politeness and configurable via settings KV (regions/sources on-off, caps); universe grown to 1,000+ real companies with the enrichment queue drained and honest counts reported; in-app auto-scan scheduler (interval setting, off switch, overlap guard, audit-logged, last/next run surfaced in Settings + dashboard) plus `npm run scan`; dashboard tuned for the daily operating rhythm |
| P1-08 | Closeout: key activation, verify, deploy current tree | in-flight (claimed 2026-07-07: env-key precedence in src/ai, live dossier check, OpenRegister financials enrich (P3-02c), P1-07 dashboard tail, full verify, backup + redeploy 3100 on the current tree) | driver + connector + platform-ui + ai-layer | P1-07, P3-02b |
| P1-06 | Enrichment wave 2: patents, market fragmentation, FR website discovery | done (patents: EPO OPS needs a key + Espacenet ToS forbids automation + Patentstyret API dead → EPO Linked Open Data SPARQL is the keyless source; patentscan step with exact normalized-name+country matching (src/lib/entity-match.ts, generic names refused, observed-absence ≠ unknown) → patents table, so.tech.patent_portfolio live (59 conclusive scans, 2 companies matched — Spilka 7 EP apps, Lonevåg 2 — 0 false positives on inspection; patent_quality stays notYetCollected, LOD has no citations/legal status); aq.mkt.fragmentation from derived NACE-division×country cohorts (src/db/cohort.ts, no fetch, lower-bound scoring capped at the §3 rungs, derived base 0.5, basis in evidence, 65 companies); FR website discovery via ADEME RGE directory in the FR connector's enrich (SIRET-keyed, directory-profile URLs filtered, 23 lookups → 13 websites incl. e-mail-derived) feeding same-pass webscan (queue reordered enrich→webscan→patentscan); acceptance on temp copy (96 slots, live polite): DC median 0.22→0.27, max 0.36→0.41, DC≥0.35 4→15, ranked 2→7 (+5: Assa Abloy, dormakaba, Husqvarna Norge, Lindqvist, Lonevåg — 4 of the 7 measured in the 0.31–0.34 cluster crossed; Agder Ventilasjon/Spilka/Monark remain at 0.33–0.34), 10 FR SO-coverage-unlocked but stand_out_fail (thin sites), 33 GLEIF-only stubs (DC 0.04) unreachable by enrichment — next binding constraint: DACH registry depth (officers/financials) for AT/DE + FR officer birth dates; 211 tests green, full verify loop green) | connector + scoring | P1-05 | The three highest-yield sources from P1-05's acceptance run land: (1) patent signals into so.tech.* from a genuinely free/public source covering NO/DK/FR with conservative applicant-name entity matching (no false positives); (2) aq.mkt.fragmentation as a derived registry-cohort computation (no external fetch, basis stored as evidence, honest class-B confidence); (3) FR website discovery via legitimate public paths feeding the existing webscan. Acceptance: drain enrichment queue on a temp DB copy with live polite fetches, re-score, report before/after DC distribution + newly ranked honestly |

### P1-02 implementation plan (scoring model migration)

Follow .cursor/skills/scoring-engine-change throughout; framework §1.4 has the
old→new mapping table.

1. Extend `src/lib/types.ts` additively: `DealScoreResult` with dimension scores
   AQ/CP/SO (0–100), `DataConfidence` (0–1, two decimals), gates/caps/flags, and
   the DealScore composite — keep `ScoreResult` alive until UI cutover completes.
2. Create the signal registry module in `src/scoring/`: one declaration per factor
   (id, inputs, direction, weight, pillar, dimension, availability class) from
   framework §3–§5, replacing the inline `add()` calls in `computeScore`; port
   existing signals via the §1.4 table (fit → hard gates + AQ, sellability → CP,
   confidence → DC with the §6 formula).
3. Implement the §2.1 roll-up: factor → pillar → dimension with weight
   renormalization over available factors at each level; `DealScore =
   (0.40·AQ + 0.30·CP + 0.30·SO) × (0.5 + 0.5·DC)`; hard gates (§7.2) evaluated
   first; caps and flags per §7.3 with the §7.5 evidence contract on every factor.
4. Enforce missing-data (§1.2) and fact-ownership/no-double-counting (§2.6) rules
   in the registry itself, not per-callsite.
5. Additive `scores` schema change per .cursor/skills/db-schema-change: columns for
   AQ/CP/SO/DC/DealScore + flags JSON alongside the old columns; generate + apply
   migration; scan path (`src/connectors/sync.ts`) writes the new shape.
6. UI cutover per UX charter §1.4-compatible components (§5): ScoreBadge +
   mandatory ConfidenceIndicator + FlagChip replace the fit/sell/conf pills;
   tier ramp §4.4 keyed off DealScore; evidence popover renders the §7.5 fields
   (coordinate with R-04).
7. Tests: port `tests/scoring.test.ts` fixtures to the new model; add
   missing-input fixtures (signal excluded, DC reduced, no evidence entry) and a
   rank-regression fixture — relative order changes must be deliberate and stated.
8. AI charter golden-set requirement (§4.1): update/create golden fixtures under
   `tests/` for dossier/letter/analyst that embed score results so prompts read the
   new shape via `extractFacts`/`factsForPrompt`; validators and fallback goldens
   stay green — no AI surface ships against the new model without its golden set.
9. Verify loop green (lint, typecheck, tests, build); alerts' score_change
   threshold reviewed against DealScore semantics before enabling re-score alerts.

## Phase 2 — Depth: profiles, pipeline, monitoring, valuation

| id | workstream | status | owner-role | depends-on | definition-of-done |
|---|---|---|---|---|---|
| P2-01 | Company profile + grounded dossier | done (delivered in F-04: profile page with registry links + financials + officers; dossier + owner letter on provider-agnostic AI with deterministic fallback; §6.3 egress gate added by F-09. Golden-set eval harness NOT delivered — filed as R-06) | ai-layer + platform-ui | P1-01, P1-02 | Profile page with provenance-tagged data; AI dossier grounded per AI charter, works on deterministic fallback; golden-set eval harness in place and passing |
| P2-02 | Pipeline CRM | done (delivered in F-04: kanban with canonical stages, notes, persisted moves; confirmation matrix for stage changes/deletes filed as R-02) | platform-ui | P1-03 | Stage-based deal pipeline; companies move from screener into pipeline; state persisted |
| P2-03 | Watchtower alerts + re-scoring triggers | done (delivered in F-04: scans re-fetch, re-score and write new_match/score_change/sync alerts to the watchtower UI; scope note — triggers are scan-driven for the whole universe, no per-company watch toggle or scheduler) | connector + scoring + platform-ui | P1-01, P1-02 | Registry change detection triggers re-scoring and user-visible alerts on watched companies |
| P2-04 | Valuation / LBO toolkit | done (delivered in F-04: benchmark estimator with ranges + confidence, interactive deal calculator with DSCR/MOIC/IRR; estimates labeled per charter) | scoring + platform-ui | P1-01, P1-02 | Multiple-based valuation ranges and LBO sanity math (per .cursor/skills/ma-domain); outputs labeled as estimates with confidence |

## Phase R — Charter-conformance backlog (filed by F-09, 2026-07-07)

Structural gaps found while auditing the delivered v1 against the charters —
genuinely missing structures, not mechanical fixes (those were applied in F-09).
All unblock on F-09 (done) and may run in parallel unless noted.

| id | workstream | status | owner-role | depends-on | definition-of-done |
|---|---|---|---|---|---|
| R-01 | Command palette + global keyboard map (ux §1.1) | done (2026-07-07: Cmd/Ctrl+K palette in src/components/command-palette.tsx mounted from layout — section navigation, fuzzy company jump via new read-only GET /api/companies/search (name/registry-key/registry-id, DealScore+DC+tier shown per U9), quick actions (new buy-box, run scan→screener, toggle confidential-egress→settings, shortcut overlay); subsequence ranking + honest empty state in src/lib/palette.ts; global keymap: `g d/s/p/t/w/g` sequences, `?` overlay, `/` focuses [data-global-search] input; screener j/k bootstrap focuses the grid from anywhere (DataTable itself already owned j/k/x/e/Enter — kept, modifier-combo passthrough added); sidebar Search… trigger; focus trap + combobox/listbox ARIA + focus restore; 23 new tests in tests/palette.test.ts, verify loop green at 128 tests) | platform-ui | — | Cmd/Ctrl+K palette (navigate, fuzzy company search, entity actions); `/`, `j/k`, `Enter`, `x`, `e`, `o d p`, `Esc` per the §1.1 table; works on every table surface |
| R-02 | Confirmation matrix + optimistic-update allowlist (ux §1.2–1.3) | done (2026-07-07: canonical ConfirmDialog + promise-based useConfirm in src/components/confirm-dialog.tsx (reason-required + type-to-confirm variants, focus trap/restore, Esc, busy state); screener's local copy deleted and its bulk-add >25 + CSV-export confirms rewired to it; pipeline stage guards in src/lib/pipeline-stages.ts — forward past `contacted` confirms, `passed`/regress require a stored reason appended to deal notes, deletes confirm with consequence, moves are pending-not-optimistic with failure flash; thesis gate/weight edits confirm with honest re-score N (scoreCount added to GET /api/theses), thesis deletes state score loss; settings ai_send_confidential off→on confirms egress widening (never on disable); watch/unwatch stays allowlisted-optimistic per §1.3 — no dialog; tests/confirm-guards.test.ts covers guards + stage-list drift + affectsScoring) | platform-ui | — | ConfirmDialog per §5; stage changes past `contacted` confirm; `passed`/stage-regress require stored reason; thesis weight/gate edits show re-score impact; deletes confirm (type-to-confirm for bulk); mutations follow the §1.3 allowlist |
| R-03 | Screener spec conformance (ux §3, §5) | done (2026-07-07: /screener ships S1–S10 minus saved views → R-03b. Virtualized DataTable primitive (sticky header, fixed row heights, roving focus j/k/x/e/Enter, shift-range bulk selection, row expansion with per-pillar breakdown), 4 column sets with DealScore+AQ/CP/SO+status pinned, FilterRail with SQL-computed live facet counts (country/sector/status/tier/score/DC/profit/owner-age/employees/flags) + active chips, full URL-state contract in src/lib/screener-params.ts (legacy /discovery params redirect), SQL-side filter/sort/count/facets in src/db/screener.ts, bulk add-to-pipeline (>25 confirms)/watch (settings KV)/CSV export (confidential-excluded default, §7.4 confirm + audit), loading/empty/error/provisional states, evidence popovers on every score datum; 32 new tests (105 total green), verify loop green) | platform-ui | — | DataTable primitive (sticky header, virtualization, fixed row heights, column sets, roving focus, bulk selection), FilterRail with live counts + active-filter chips, filter/sort state in URL searchParams, saved views persisted, SkeletonRow loading states |
| R-03b | Saved views per thesis (ux §3 S7) | done (2026-07-07: saved_views table via additive migration 0009 (thesis_id FK cascade, NULL = any-buy-box scope; chain verified on a VACUUM INTO temp copy — live db untouched, updates on next boot); CRUD /api/views + /api/views/[id] with requireSameOrigin + zod boundary — junk a tolerant parse would silently drop → 400, unknown params preserved verbatim (S6 forward-compat), name collisions → 409, meta params thesis/view stripped server-side, scope derived from the state string; ScreenerState gains `view` (queryKey-ignores it) + savedViewPayload/normalizeSavedViewState/savedViewHref/screenerParamIssues in screener-params.ts; toolbar Views menu: save current, apply (URL rewritten from stored state — S6 stays the source of truth), active-view label + dirty dot (canonical normalize compare), update-to-current-filters, optimistic rename (§1.3 allowlist), default-per-scope star applied on thesis switch (bare/shared URLs never overridden), delete via canonical ConfirmDialog (danger), honest empty state; palette group "Saved views" fetched on open, thesis-scoped on the screener, all-scopes elsewhere; zod added as a direct dependency. 37 new tests (248 total green): zod boundary rejections/tolerance, save→load→identical-params round-trips, per-thesis scoping + one-default-per-scope + FK cascade in SQL over the real migration chain; verify loop green (lint 1 pre-existing DataTable warning, typecheck, tests, NEXT_DIST_DIR=.next-verify build); CRUD/403/409/dirty-indicator smoke-tested on a temp-DB server :3215) | platform-ui | — | Persist named views (full screener URL-state string per src/lib/screener-params.ts serialize/parse) per thesis; list/apply/rename/delete in the screener toolbar; default view per thesis; URL stays the source of truth when a view is applied |
| R-04 | Provenance + evidence UI (ux §5, framework §7.5) | done (2026-07-07: SourceTag shipped (src/components/source-tag.tsx — source + relative/absolute date + freshness state + detail popover with full-target ref link §6.4 + method + snippets; unknown source ids render generically) and rolled out across the profile: header, per-field registry-record card (unknown provenance fields listed generically), officers, financials filed-by line, estimates tagged `derived`; EvidencePopover extended additively — §7.5 raw inputs, SourceTag provenance, format.ts numbers, unknown flag-severity/status fallbacks; evidence explorer on ScorePanel renders stored result_json only via src/lib/evidence.ts + src/components/evidence-tree.tsx (dimension → pillar → factor → detail, weight→effective weight, contribution, confidence, missing factors named only when live registry frameworkVersion matches the stored result, renormalization + LOW_COVERAGE stated honestly, unknown future pillar ids render as generic groups); web-signal card shows every fact with snippet quote + URL + scan date + explicit none_found states (src/lib/web-facts.ts; unknown keys/value shapes generic); data-health strip: per-source freshness (src/lib/freshness.ts, §6.2 cadences incl. accounts-year expectation), DC with ×(0.5 + 0.5·DC) formula, status/status_reason + FlagChips; profile loading.tsx skeleton + Esc/outside-click popover dismissal; read path: getBundle now also loads web_signals (feeds profile + AI grounding). 30 new tests (evidence tree from stored fixture incl. drifted-version + unknown-pillar cases, freshness thresholds, web-fact display) — 158 total green; lint/typecheck/build green (NEXT_DIST_DIR=.next-verify); no schema/scoring/connector/screener changes, live 3100 untouched) | platform-ui | — | EvidencePopover as the only evidence renderer (value, weight, contribution, reason, flags, provenance) fed from stored per-field provenance + score evidence; SourceTag (source + fetched-at + followable ref) wherever a datum renders outside a table; coordinate shape with P1-02 |
| R-05 | Light theme completion + toggle (ux §4.1) | done (2026-07-07: light theme completed + toggle shipped. Tokens: light block holds §4.4 surfaces/borders/fg/shadows exactly; colored *text* tokens (tier a–d, risk gate/cap/warn, accent, fg-muted, fg-faint) adjusted one Tailwind ramp step darker (cap/warn two) because the §4.4 table's light values fail the charter's own AA clause (warn #d97706 = 3.0:1 on white) — per-token deviations + ratios documented in globals.css; new `--overlay`/`bg-scrim` token replaces the four raw `bg-black/50` dimmers; unused raw-palette violet Badge tone removed → src is grep-clean of hex/rgb/hsl/palette classes outside globals.css + icon.svg (favicon can't read custom props). Toggle: Settings → Appearance segmented control (applies instantly, honest persistence note) + palette "Toggle theme" action; persisted in settings KV key `theme` (validated dark\|light, additive EDITABLE_KEYS entry) with localStorage mirror + inline head boot script (Next preventing-flash pattern, suppressHydrationWarning) + ThemeSync KV reconciliation; dark default when unset. 22 new tests (tests/theme.test.ts): both-block token parity incl. every var()/@theme reference across src, purity scan, computed WCAG checks in BOTH themes — body/muted/tier/risk/accent text ≥4.5:1 on surfaces and /10 chip tints, fg-faint held to the §4.4 UI 3:1 bar (charter's own dark value is 3.7:1), boot-script contract. Verified on a .next-verify server (temp DB copy, port 3214, live 3100 untouched): boot script + dark attr on every route, KV round-trip incl. invalid-value + cross-origin rejection, built CSS carries light block + scrim, boot script exercised against a DOM shim (light/dark/unset/junk/storage-throw). Verify loop green: lint (1 pre-existing DataTable virtualizer warning), typecheck, 211 tests (189 pre-existing + 22 new), production build) | platform-ui | — | `[data-theme="light"]` token values (already in globals.css) verified across every surface; remaining raw-palette classes (e.g. violet badge tone) tokenized; visible toggle persisting the choice; dark stays default |
| R-06 | AI golden-set eval harness (ai charter §4) | queued | qa + ai-layer | — | Golden fixtures under tests/ for dossier, letter and analyst parsing — happy path, sparse-data, conflicting-sources, and trap case each; validators + deterministic-fallback goldens run in `npm run test`; no live registry/LLM calls |
| R-07 | Security deferred hardening (security charter §9.2) | blocked (trigger-bound, not schedulable: field-level encryption before backups/cloud-sync/second user; sessions+authn before any non-loopback bind or hosted deploy; roles before second user; CSP/TLS+TOTP before hosted deploy; restricted-class local pipeline before first diligence upload; DSAR tooling on first request. Also: any future export surface must ship with §7.4 confirm + audit + confidential-excluded defaults — no export exists today) | platform-ui + docs | — | Each §9.2 hardening lands before its trigger event fires; triggers re-checked whenever deployment mode or user count changes |

## Phase 3 — Expansion: outreach, more sources, multi-tenant

| id | workstream | status | owner-role | depends-on | definition-of-done |
|---|---|---|---|---|---|
| P3-01 | Outreach drafting | queued | ai-layer + platform-ui | P2-01, P2-02 | Draft-only outreach with a mandatory human gate; GDPR/UWG compliance rules enforced; nothing is ever auto-sent |
| P3-02 | German registry access-path research + decision | done (2026-07-07: decision memo at docs/german-registry-access.md — v1 path is a FREE de-handelsregister connector on the official portal's SI XJustiz-XML inside the 60/h Nutzungsordnung cap (identity+officers/birth-years+history+status; ~50/h throttle, optional free whitelist-IP at AG Hagen); financials have NO polite free automation path (UReg robots-disallowed, Bundesanzeiger ToS-forbidden) → estimation ladder, or €59/mo OpenRegister pending user decision; Offene Register rejected (data frozen 2019), OpenCorporates rejected (free tier non-commercial), Transparenzregister legally closed (ECJ C-37/20). Implementation filed as P3-02b, financials decision as P3-02c) | research | P1-01 | ~~German registry coverage behind the Connector interface~~ → re-scoped 2026-07-07: research + decision memo for the German access path; implementation split to P3-02b/c |
| P3-02b | Implement de-handelsregister connector (portal SI XML) | done (2026-07-07: src/connectors/de-handelsregister/ shipped — JSF portal flow (session+ViewState, mutex-serialized) → hit-list parse → free SI XJustiz-XML (nachricht.reg.0400003) parsed conservatively via known code lists only (courts/roles/legal forms/status in codes.ts); identity + DE:court:HRA/HRB key, status incl. liquidation/insolvency roles, founding, address, purpose, officers with roles + birth YEARS (charter F7); per-field provenance "HRB n, Amtsgericht X — SI, www.handelsregister.de". Politeness: 72s host throttle (http.ts) + rolling-hour budget 40/40 (budget.ts, PortalBudgetError) + PortalBlockedError stop-and-flag + sync.ts DE caps (4/scan, 2/queue-batch). GLEIF-stub backfill (backfill.ts): refusal-first matching (register number scope, exact normalized name, Ortsteil-aware city guard), key upgrade LEI:→DE:, issuing-registry merge protection in persist.ts. Live acceptance on temp DB copy: 5 distinct stubs attempted (8 lookups incl. retries), 4/5 backfilled (REX Sanitär-Heizung, HSP Heizung-Sanitär-Partner, Klemens Sieb, HELTA), DC 0.03→0.15 each, officers with birth years ingested, 1 honest miss (Schenkelberg: SI download failed twice), 35 portal requests over ≈40 min across two sub-cap windows, zero blocks; 96 DE stubs remain for organic queue drain. Announcements-feed watchtower NOT built (deliberate: founding/dissolution parsed from SI history instead — a portal announcements poller would eat the 60/h budget); financials absent by design → estimation ladder + honest-absence UI verified. 34 fixture tests; 302 total green; lint/typecheck/build green. Live 3100 untouched (P1-07 mid-deployment) — connector activates on next server restart + scan) | connector | P3-02 | Per docs/german-registry-access.md §3: search→SI XJustiz-XML flow behind the Connector interface; identity (HRA/HRB+Amtsgericht key), officers with birth-year minimization, appointment dates, status; provenance sourceId de-handelsregister + portal ref on every field; throttle ≈65–75 s/request (documented 60/h cap), per-scan cap 8, long-TTL cache, stop-and-flag on captcha/block; announcements feed for watchtower; synthetic XJustiz fixtures + one manual live probe; no financials in scope |
| P3-02c | German financials source (paid) decision + enrich step | in-flight (P1-08 agent: user approved OpenRegister — OPENREGISTER_API_KEY present in .env.local; building the financials enrich step per memo §5 Option A) | user + connector | P3-02b | User picks a financials option; if paid: enrich step pulling structured accounts with aggregator provenance (DC base 0.75, provider ref + filing ref per datum) feeding aq.fin.*; if free-only: explicit acceptance that DE targets score without aq.fin depth |
| P3-03 | Monetization / multi-tenant groundwork | queued | platform-ui | P2-01, P2-02, P2-03, P2-04 | Tenant/account model groundwork laid without regressing single-user flows |
