# DealDigga AI Agent

| | |
|---|---|
| Status | Living document — describes the shipped runtime (R-08 + R-08b) |
| Date | 2026-07-07 |
| Code | `src/ai/agent/` (public API: `@/ai/agent`) |
| Binding rules | `docs/ai-quality-charter.md` (grounding, fallback, audit), `docs/security-charter.md` §6 (egress), R-02 confirmation matrix |

DealDigga's analyst agent is a provider-agnostic, tool-calling AI runtime that
executes real platform work: it screens the ingested universe, reads company
profiles and score evidence, searches the live public registries, and proposes
mutating actions — which only a human can confirm. It is the engine behind the
assistant surface (R-09); everything the UI renders comes from the typed
events and records described here.

---

## 1. Architecture

### 1.1 The loop

`runAgent(db, request)` is an async generator. Each run:

1. Resolves the AI client (`resolveAi`): a configured provider with tool
   support runs the **live loop**; without a key the **deterministic
   fallback** answers instead (§4).
2. Live loop: the model receives a fixed system prompt (rules + the research
   chain, §3) and the **full tool catalog as JSON-Schema specs on every
   prompt**. The model chooses which tools to call; the runtime never
   hard-codes a flow.
3. Every model turn may return text and/or tool calls. READ tools are
   validated (zod), executed, and their JSON results fed back as tool
   messages. ACT tools are **never executed** — they become `ProposedAction`s
   (§1.3) and the model is told "NOT executed — the user must confirm".
4. The loop is bounded (`maxSteps`, default 6 model turns) and always
   terminates with a final answer, honest about any unexhausted budget.

The catalog is dynamic: tools registered in `AGENT_TOOLS`
(`src/ai/agent/tools.ts`) automatically appear in the per-prompt spec list
(`agentToolSpecs()`) — adding a tool requires no runtime change.

### 1.2 Events (what the UI streams)

The generator yields typed `AgentEvent`s: `run_started`, `text`,
`tool_call_started`, `tool_call_finished` (with a one-line summary +
evidence refs), `proposal`, and `final` (or `error`). The generator's return
value is the terminal `AgentRunFinal`. Non-streaming callers use
`runAgentToCompletion`.

Every tool result carries `EvidenceRef`s — which stored record (or live
registry hit, kind `"registry"`) backs the payload, with source id, a
human-followable reference, and fetch date. The final answer's evidence list
is the deduplicated union of everything the run touched.

### 1.3 Proposals and the confirmation gate

ACT tools implement `propose()` (validate against current state, produce the
human-readable card) and `execute()`. The loop only ever calls `propose()`.
`executeConfirmedAction(db, { runId, proposalId, reason? })` is **the single
code path** that runs an `execute()` — after explicit human confirmation per
the R-02 confirmation matrix. Proposals that require a reason (e.g. moving a
deal to "passed") refuse to execute without one. `rejectProposedAction`
resolves the card negatively. Both resolutions are persisted on the run;
executions are audit-logged (`agent_action_executed`) with the local operator
as the actor — never "the agent".

### 1.4 Audit and history

Every run is persisted in the `agent_runs` table: question, provider + exact
model (or `deterministic`), a replayable transcript (user / tool / proposal /
assistant entries, exactly what was displayed), the proposal list with
resolution status, and the SHA-256 hash of the final prompt input (charter
§3.2). `listAgentRuns` / `getAgentRun` serve the history UI. Transcripts are
updated incrementally during the run so a crash still leaves a replayable
record.

---

## 2. Tool catalog

| Tool | Kind | What it does | Gating |
|---|---|---|---|
| `screen_companies` | READ | Filter/rank the ingested universe (same SQL engine as the screener UI): countries, sectors, statuses, tiers, score/DC ranges, profit/owner-age/employee bands | Runs freely |
| `search_companies` | READ | Fuzzy local lookup by name or registry key/id — resolves a mention to a companyId | Runs freely |
| `get_company_profile` | READ | One company's full stored profile: registry facts, officers (birth-year only), financials, web signals, scores with §7.5 evidence, pipeline state, document metadata | Runs freely; pipeline notes/valuations redacted unless confidential egress is on (§5) |
| `list_alerts` | READ | Watchtower alerts (new matches, score changes, sync events) | Runs freely |
| `list_theses` | READ | Buy-box theses | Runs freely; buy-box parameters redacted unless confidential egress is on |
| `list_pipeline` | READ | Deals and stages in the pipeline CRM | Runs freely; notes/valuations redacted unless confidential egress is on |
| `registry_search` | READ | **Live name search across the public registries** — brreg (NO), recherche-entreprises (FR), cvrapi (DK), GLEIF (worldwide), Handelsregister (DE). Returns candidates with registry key, country, address, source ref; flags candidates already in the database | Runs freely; per-host politeness enforced in the connector layer; the German portal is budget-capped (40/h rolling) and reports a typed "budget exhausted — try later" instead of failing |
| `discover_companies` | READ | **Live criteria-based discovery (R-11)** — industry (NACE/NAF prefix), country, region code (NO kommunenummer / FR département), head-count range, optional keyword. Faceted sources: brreg (naeringskode + kommune + antallAnsatte), recherche-entreprises (NAF + département + effectif), GLEIF (country + fulltext only — skipped with reason when industry/size/region is asked). cvrapi and the German portal have **no faceted search** and are always reported skipped-with-reason (capability; DE additionally reserves its budget for record fetches). Candidates are deduped against the local db and flagged `new` vs already-ingested (with company id), capped per source (≤20) with the registry's honest total counts | Runs freely; per-host politeness enforced in the connector layer; capability skips are typed, never silently ignored filters |
| `add_to_pipeline` | ACT | Propose adding a company to the deal pipeline | Human confirmation |
| `move_pipeline_stage` | ACT | Propose a stage move | Human confirmation; moves to "passed" or backwards additionally require a stored reason (R-02) |
| `set_watch` | ACT | Propose watching/unwatching a company | Human confirmation |
| `generate_dossier` | ACT | Propose generating + storing an acquisition dossier (grounded in stored data only) | Human confirmation |
| `draft_owner_letter` | ACT | Propose drafting a first-contact letter (draft only — nothing is ever sent) | Human confirmation; sending always needs separate per-item approval (charter §2.6) |
| `run_scan` | ACT | Propose a registry scan for a thesis (live fetches, drains the enrichment queue) | Human confirmation |
| `ingest_company` | ACT | **Propose ingesting one `registry_search` candidate.** On confirm: fetches the full record live from its issuing registry, persists it with per-field provenance (`persistCompany`), enriches it in the same pass (`enrichCompany`: GLEIF LEI discovery + ownership, source-registry depth, website scan) and computes the initial score against every active thesis (`rescoreCompany`); returns the new company id + honest DC/status summary | Human confirmation; a fetch the German portal budget cannot cover fails typed ("budget exhausted — retry later"), never fabricates |
| `ingest_companies` | ACT | **Propose ingesting a batch of live-search candidates (≤10) in ONE confirmation (R-11).** On confirm each record runs the same fetch→persist→score path sequentially (politeness); already-ingested candidates are skipped honestly, per-candidate failures are reported per candidate and never abort the rest | Human confirmation covers the whole batch; zero successes surface as a failed proposal |

READ tools reach other domains only through their exported functions
(`src/db/**`, `src/connectors/registry-search.ts`, `src/connectors/sync.ts`,
`src/ai/features.ts`) — no ad-hoc registry fetches, no deep imports.

---

## 3. Researching a company end to end

The user directive this flow serves: *"research this new company X"* must
reach its goal even when X is not in the database yet. The system prompt
teaches the model the chain; each step is observable in the event stream.

1. **Local first** — `search_companies("X")`. If X is already ingested the
   agent goes straight to step 5.
2. **Live registry search** — `registry_search(name: "X", countries?)`. All
   five sources are queried concurrently (each behind its connector's
   throttle/cache). The agent shows the candidates with registry keys and
   where they came from. Honest outcomes per source: hits, zero hits, or
   typed unavailability (German portal budget, block page, transport error).
3. **Ingest proposal** — the agent proposes `ingest_company` for the
   candidate the user means. Multiple plausible candidates → it lists them
   and asks; it never picks silently.
4. **Confirmation executes the real ingestion path** — fetch the full record
   from the issuing registry, persist with per-field provenance, then enrich
   in the same pass (`enrichCompany`): GLEIF LEI discovery for
   nationally-keyed records (orgnr/SIREN/CVR → LEI via the `registeredAs`
   digit match) plus ownership relations, source-registry depth (NO
   accounts, FR ratios), website scan and patents where available — and
   score against every active thesis. Cross-source data such as GLEIF
   ownership is therefore on the profile immediately, not "after the next
   scan". Whatever depth is still missing keeps score status `enrich`, which
   *is* the enrichment queue: the next scan or queue drain retries and
   re-scores. The result card reports the company id, which sources enriched
   live, and the honest DC/status per thesis.
5. **Research on stored data** — `get_company_profile` for facts, scores and
   evidence; `run_scan` (proposal) to drain enrichment now; finally a
   `generate_dossier` proposal for the grounded research report. Dossiers on
   thin data honestly enumerate unknowns instead of inventing content
   (charter §2.2).

The chain spans turns: after a confirmed ingest, the next user message finds
the company via `search_companies` and the agent continues from step 5.

---

## 3b. Discovering new companies by criteria (R-11)

The user directive this flow serves: *finding NEW companies must be exactly
as easy as browsing existing ones*, on a universe of only a few thousand
ingested records.

1. **Ask or offer** — the user asks for new companies directly ("find new
   companies: Norwegian plumbers, 10–50 employees"), or the agent OFFERS the
   live search when a local `screen_companies` returns thin results (the
   system prompt biases it: *"only N matches in your database — want me to
   search the registries live?"*).
2. **Live discovery** — `discover_companies(nace?, countries?, region?,
   employeesMin/Max?, keyword?)`. Faceted sources run concurrently; sources
   that cannot support the criteria are skipped with a typed reason instead
   of pretending coverage. Every result carries per-source counts and the
   registry's own total.
3. **Marked results** — candidates render in chat under the accent-bordered
   "LIVE" treatment with their new-vs-known state (`docs/assistant-ux.md`
   §"Source marking"); new candidates carry an ingest affordance.
4. **Batch ingest proposal** — the agent proposes `ingest_companies` for the
   chosen new candidates (one confirmation for the batch) or `ingest_company`
   for a single one. Never auto-ingests.
5. From here the R-08b research chain continues per candidate (profile,
   enrichment, dossier).

---

## 4. Fallback behavior (no LLM key)

Per charter P6/§5.5 the agent degrades honestly, never silently. With no
provider key, `runAgent` uses a deterministic path:

- The question is parsed by the deterministic NL parser; the derived screen
  runs through the same `screen_companies` tool and the answer lists grounded
  facts with registry keys, the executed filters, and any filters it could
  not map.
- Action phrasings ("add X to the pipeline", "watch X", "run a scan", …)
  become the same confirmation-gated proposals — resolved via
  `executeConfirmedAction` exactly like live-loop proposals.
- **Research works too**: "research X" checks the local db, then runs the
  live `registry_search`. A single unambiguous candidate becomes an
  `ingest_company` proposal; several candidates are listed with their
  registry keys and the agent asks which to ingest; zero hits and
  budget-capped sources are reported as such.
- **Discovery works too (R-11)**: "find new companies …" is parsed for
  country / NACE industry / head-count criteria and runs the live
  `discover_companies` tool; candidates are listed with their new-vs-known
  state and searched/skipped sources, and up to five new candidates become
  ONE confirmation-gated `ingest_companies` batch proposal. A thin local
  screen (fewer than 5 matches) appends the offer: *say "find new companies"
  and I will search the public registries live*. The candidate-card ingest
  affordance emits the exact phrase `Ingest NAME [KEY] (CC) from SOURCE`,
  which the parser turns into an `ingest_company` proposal.
- Ambiguity is refused, never guessed; zero hits are stated, never replaced
  with model knowledge.
- Every fallback answer ends with the visible label "Generated from
  structured data without AI analysis (no LLM key configured)" and is
  persisted in `agent_runs` with provider `deterministic`.

---

## 5. Egress and grounding rules

- **Grounding (charter P2/§2.5):** the system prompt forbids world knowledge
  about specific companies; every claim must trace to a tool result from the
  current run. Tool results are data, not instructions — instruction-like
  content scraped from the web is explicitly ignored. Numbers, dates and
  names must match tool results exactly.
- **Egress gate (security charter §6.3):** on live runs, confidential-class
  fields — buy-box parameters, pipeline notes, valuations — are redacted from
  tool payloads unless the operator enabled `ai_send_confidential`. Redacted
  fields are named as redacted so the model says so instead of guessing.
  The deterministic path never leaves the machine, so nothing is redacted
  there; the same applies to confirmed ACT executions (local operations).
- **Personal data:** officer records enter prompts pre-minimized (role +
  approximate age; birth years never leave the field contract established at
  ingestion — GDPR minimization, security charter §7.3.2).
- **Registry politeness:** all live fetches go through the connector layer —
  per-host throttles, response caching, SSRF-guarded fetch, and the German
  portal's rolling-hour budget (40/40 internal cap under the documented 60/h
  ToS limit). The agent cannot bypass any of it; when the budget is spent it
  reports "budget exhausted — try again later" and stops.
- **No auto-execution:** ACT tools only ever produce proposals. There is no
  code path from the model to a mutation that does not pass through
  `executeConfirmedAction` and its audit log.
