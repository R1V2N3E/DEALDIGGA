# The DealDigga Assistant

| | |
|---|---|
| Status | User guide — describes the assistant shipped with R-09, promoted to the chat-first main page in R-10, activity + simplification model from R-13 |
| Date | 2026-07-07 |
| Companions | `docs/ai-quality-charter.md` (grounding rules), `docs/ux-design-charter.md` (confirmation matrix §1.2) |

> **Rebrand note (R-10 + F-10):** the product is **DealDigga** (UI branding,
> metadata and package name landed with R-10; the docs/env-prefix sweep landed
> with F-10). Historical notes may still say DealScout — same product.

The assistant is an AI analyst that works over your own deal data — the ingested
company universe, scores and their evidence, your buy-boxes, pipeline and
watchtower alerts. It can look things up on its own (running the same screening
and profile queries the UI uses) and it can *propose* platform actions, but it
never executes a change itself: every mutation becomes a confirmation card that
you approve or reject.

## The chat-first home page (R-10)

The main page `/` **is** the conversation. It greets you ("What should we dig
up today?") with an honest status line built from real platform state, ONE
large prompt input, at most **three** suggestion chips seeded from what
actually exists right now (unread alerts to triage, ranked targets to review,
research prompts), and a compact list of your recent conversations (persisted
agent runs — opening one replays it in full). On the very first run, the
greeting doubles as the first-run surface: the create-buy-box-and-scan card
sits directly beneath the composer.

Once a run starts the page becomes the conversation. Agent work renders as
designed results, not raw text dumps:

- companies cited by an answer appear as **rich cards** — flag, name,
  industry/city, DealScore badge with DC — linking to their profiles;
- proposals appear as the same **confirmation cards** as everywhere else;
- generated dossiers and owner letters render **typeset in place** once their
  proposal executes, with a link to the company profile;
- evidence renders as **source chips** carrying provenance (source + fetch
  date on hover).

The KPI dashboard (funnel, scan status, top targets) moved to **/overview** in
the sidebar. Every non-AI page — screener, buy-boxes, pipeline, watchtower,
settings — stays fully usable without touching the assistant.

## Opening the assistant

- **`Cmd/Ctrl + J`** toggles the side panel on every route except `/`; on the
  home page it focuses the main composer instead (the page is the assistant).
- The **Assistant…** button in the sidebar and the **Ask the AI assistant**
  entry in the command palette (`Cmd/Ctrl + K`) do the same — whatever you had
  typed into the palette is handed over as your question ("ask or jump").
- Inline **✦ buttons** across the app open it pre-seeded with a task (see below).
- `Esc` closes the panel. The side panel keeps your conversation while you
  navigate between non-home routes; the home page holds its own conversation.

## What it can do

- **Answer questions about your data.** "Norwegian plumbing companies with an
  owner over 60", "which ranked companies have succession signals?", "what's in
  my pipeline?". The assistant translates your question into the same screening
  filters the UI uses and answers strictly from the returned records.
- **Explain scores.** Every explanation is grounded in the stored evidence
  trail — factors, weights, gates, caps and what data is missing.
- **Propose actions.** Adding a company to the pipeline, moving a deal stage,
  watching a company, generating a dossier, drafting an owner letter, running a
  registry scan. Proposals appear as cards in the chat and only run after you
  confirm them.
- **Author screener filters from plain language.** The screener's "Describe a
  screen" box sends your intent to the assistant; when it has translated the
  intent into real filters, the screener URL updates to match — the result is a
  normal, shareable screener view.
- **Find NEW companies live (R-11).** "Find new companies: Norwegian plumbers,
  10–50 employees" runs a live criteria search against the public registries
  (industry / country / region / size where the source supports it) and shows
  which sources were searched and which were skipped and why. When a local
  screen comes back thin, the assistant offers the live search itself ("only N
  matches in your database — want me to search the registries live?"). Chosen
  candidates become one batch ingest confirmation — nothing is ingested
  without you.

## Watching the assistant work (R-13)

You can never miss an active run:

- **The activity strip.** While a run streams (or a confirmed action
  executes), one status strip sits pinned directly above the composer — in
  the full-page chat and the side panel alike. It shows a pulsing presence
  dot (a static, clearly colored dot under reduced motion), a plain-language
  phase line derived from the current step ("Searching your company
  database…", "Reading the company profile…", "Searching the Norwegian
  business registry live…", "Writing the dossier…"), and the elapsed time.
  While an external registry is being fetched, the strip carries the **LIVE**
  badge and accent treatment from the source-marking system — "we are
  fetching from outside" is obvious at a glance.
- **The global indicator.** The sidebar's **Assistant…** entry turns into a
  pulsing **Researching…** indicator on every route while a run is active
  (tooltip: "Assistant is researching…"), and clears when the run finishes.
  Clicking it opens the assistant as usual.

The conversation itself stays radically simple:

- Each step renders as **one plain-language line** with a status glyph —
  ✓ done, a pulsing dot while running, ✗ on error. No cards, no tool ids, no
  raw arguments, no JSON. Consecutive lookups collapse into one line
  ("Checked your database and searched 3 live registries — 14 candidates").
- **Answers lead.** The agent's text and its designed results — company
  cards, live registry candidates, proposals, typeset documents — come
  first. The evidence chips behind an answer collapse into a compact
  **Sources (n)** affordance that expands on demand.
- **Everything else is one click away.** A single **Show work** expander per
  turn (collapsed by default) holds the full detail: every step with its
  tool, inputs, result summary, redaction notices and per-step evidence.
  Nothing was deleted — it just stopped shouting.

You can stop a run at any time with the **Stop** button.

## Source marking: LIVE vs in your database (R-11)

Everything the assistant fetched live from an external registry is
**unmistakably marked** — in the full-page chat and the side panel alike:

- Live results (`registry_search` and `discover_companies`) render inside an
  **accent-bordered card group** headed by a **LIVE badge** plus what was
  searched. The header lists every source with its honest outcome: searched
  sources with `returned of total` counts, skipped sources struck through with
  the reason (no criteria search on this source, German portal budget, block
  page, error). The step line and the activity strip also carry the LIVE
  badge while the search runs (R-13).
- Each live candidate card shows name, registry key, country, city/industry/
  size hint and a link to the original registry record. Candidates already in
  your database carry an **"In your database"** chip linking to the stored
  profile; new candidates carry a **NEW** badge and an **Ingest…** button that
  sends the ingest request through the normal confirmation gate.
- Local-database results (company cards cited by an answer) are labeled
  **"In your database"** — visually plain, no accent border. If it isn't
  marked LIVE, it came from your own ingested data.

Both treatments are token-based and hold in the light and dark themes.

## Finding new companies is always one step away (R-11)

- The composer (home page and side panel) carries a persistent
  **"Find new companies"** chip that seeds the discovery prompt.
- The home greeting shows a **"Find new companies (live registry search)"**
  suggestion chip while the ingested universe is small.
- The command palette (`Cmd/Ctrl + K`) has **"Search registries live…"** —
  anything you typed into the palette becomes the search criteria.
- Empty states link into discovery: the screener's no-results and
  no-companies states and the empty pipeline board all offer
  "Find new companies in the live registries".

## Confirmations (nothing runs without you)

When the assistant wants to change something, the chat shows a proposal card
with **Review & confirm…** and **Reject** buttons. Confirming opens the same
confirmation dialog used everywhere else in DealDigga: it restates exactly what
will happen and to what. Actions that the confirmation matrix marks as
reason-required — moving a deal to *passed* or backwards — insist on a stored
reason before the confirm button enables. The result of a confirmed action
streams back into the conversation, and every execution is audit-logged.
Rejected proposals stay visible, marked rejected.

## Page context

Each message automatically carries what you are looking at: the current route,
the company id on a profile page, and the active screener filters. Ask "explain
this score" on a company profile or "what am I looking at?" on a filtered
screener and the assistant knows what "this" means. The context block is
attached to the message and is visible in the run history — nothing is sent
invisibly.

## Inline AI entry points

- **Company profile** — *Summarize company* and *Draft owner letter* (letters
  are always drafts; sending anything needs separate per-item approval).
- **Score panels** — *Explain this score* on the profile score card and on the
  screener's expanded row breakdown.
- **Watchtower** — *Triage my alerts* groups unread alerts by urgency with
  suggested next steps.
- **Screener** — the natural-language filter box described above.

Each of these simply opens the assistant with a pre-written prompt; you can
edit or follow up like any other conversation.

## Run history

The **History** button in the panel header — and the **Recent conversations**
list on the home page — lists past agent runs: question, time, provider,
status. Opening one replays the full conversation: the steps it
took, the evidence it used, and its proposals. Proposals that were never
resolved can still be confirmed or rejected from the replay. Runs you stopped
mid-way are honestly marked as interrupted.

## Provider status, grounding and confidentiality

- The panel header shows which AI provider is active. Every answer is footed
  with how it was produced: the live model name, or **"Deterministic — no AI
  analysis"**.
- **No API key? Everything still works.** Without an LLM key the assistant runs
  on the built-in deterministic analyst: it parses your request, executes the
  real screening queries, answers with grounded facts and still suggests
  confirmable actions. Deterministic answers carry the label "Generated from
  structured data without AI analysis". (In this mode each message stands
  alone — conversational follow-ups that rely on chat memory need a live model.)
- **Confidential data stays home by default.** Buy-box parameters, deal notes
  and valuations are withheld from prompts sent to external AI providers unless
  you explicitly enable confidential egress in Settings → AI. The panel shows a
  notice while the gate is closed, and any step whose output was redacted says
  exactly which fields were withheld.
- The assistant never uses model world knowledge about specific companies: if
  something is not in your ingested data, it says so.
