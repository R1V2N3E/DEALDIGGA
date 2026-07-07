# DealDigga UX & Design Charter

| | |
|---|---|
| Status | Binding spec — v1.0 |
| Date | 2026-07-07 |
| Applies to | Everything under `src/app/` and `src/components/`; every rendered surface |
| Companions | `docs/evaluation-framework.md` (scores, tiers, evidence contract §7.5), `docs/ai-quality-charter.md` (AI surfaces, human gates), `.cursor/skills/ui-feature` (code conventions) |
| Enforcement | Rules are numbered or section-addressed. A PR violating one is rejected in review citing the rule. §7 is the per-PR checklist. |

Users are dealmakers evaluating million-euro decisions, not developers. The UI's job is to make dense, uncertain financial data scannable and every conclusion inspectable — and to make mistakes structurally hard. This charter supersedes the create-next-app template defaults currently in `src/app/` (placeholder page, Arial fallback, `prefers-color-scheme` theming).

---

## 1. UX principles (binding)

- **U1 — Established patterns only.** Use the boring, known interaction: tables sort by clicking headers, kanban cards drag, `Cmd/Ctrl+K` opens a palette, `Esc` closes. If a control needs explaining, it is wrong — redesign it, don't add a tooltip tutorial.
- **U2 — Progressive disclosure for density.** The hierarchy is: ranked list → score breakdown (dimensions/pillars) → factor evidence trail → raw source (registry link / stored filing). Each level is exactly one click/keypress from the previous. Never flatten all levels onto one screen; never require more than one action per level.
- **U3 — Every number is explainable.** Every score, tier, estimate, and derived metric opens its evidence (signal inputs, weight, contribution, reason, provenance with source + fetch date — framework §7.5) via click or `Enter`. A rendered number with no evidence path is a bug, same severity as a score without evidence in the engine.
- **U4 — No dead ends.** Every empty, error, and zero-result state states *why* it is empty and offers *one* concrete next action (`EmptyState`, §6). Never render placeholder or sample company data (ui-feature skill). Filters that produce zero results keep the active-filter chips visible with one-click removal.
- **U5 — Consequential actions get context-rich confirmation.** See the matrix in §1.2. Confirmations restate what will happen and to what ("Advance *Femtotec GmbH* to LOI", "Re-scores 1,204 companies"). Buttons name the action ("Send letter"), never "OK/Yes". No bulk approval of gated actions (AI charter §3.1).
- **U6 — Latency honesty.** Skeletons (`SkeletonRow`, dimensionally identical to loaded content) for loads; streaming with per-section progress and a cancel control for dossier/AI generation; determinate progress for sync runs. Optimistic UI only for trivially reversible actions (§1.3). Never fake completion; never block the whole screen for a partial fetch.
- **U7 — Keyboard-first for power users.** Full keymap in §1.1. Every action reachable by keyboard; visible focus ring on every interactive element; roving focus in tables.
- **U8 — One name per concept.** UI vocabulary comes from the evaluation framework: DealScore, Tier A–D, AcquisitionQuality (AQ), CloseProbability (CP), StandOutQuality (SO), DataConfidence (DC), gate/cap/warning. Abbreviations AQ/CP/SO/DC are allowed in dense contexts with expansion on hover. Never invent synonyms ("rating", "match %"). Registry-native terms (Prokura, HRB, Gesellschafterliste) render as-is with a hover explanation, never lossily translated.
- **U9 — Uncertainty is visible, never hidden.** Estimates always carry an `est.` marker and their interval one interaction away; low-confidence values render muted (§4.4), never omitted. A score never appears without its DC companion.
- **U10 — Personal-data minimization in render.** Officer age renders as an age or bracket derived from birth year; the UI never displays a full birthdate anywhere, even where a source supplied one (ma-domain/GDPR).

### 1.1 Keyboard map (global unless noted)

| Key | Action |
|---|---|
| `Cmd/Ctrl+K` | Command palette: navigate, fuzzy company search, actions on current entity |
| `/` | Focus the current screen's search/filter input |
| `j` / `k` | Next / previous row (screener, watchtower, any `DataTable` list) |
| `Enter` | Open focused row/company |
| `e` | Expand/collapse focused row's score breakdown (screener) |
| `x` | Toggle selection on focused row |
| `a` | Add focused/selected companies to pipeline |
| `g` then `d/s/c/t/p/w/v/,` | Go to Dashboard / Screener / Companies / Theses / Pipeline / Watchtower / Valuation / Settings |
| `Esc` | Close palette/popover/dialog; then clear selection |
| `?` | Shortcut overlay |

### 1.2 Confirmation matrix

| Action | Guard |
|---|---|
| Send outreach (letter/call hand-off) | Per-item modal: draft + facts-used citations + compliance checklist result; approval by the named user; never bulk (AI charter §2.6/§3.1) |
| Pipeline stage change past `contacted` | Confirm dialog with company + target stage; human-only, AI may only recommend |
| Move to `passed` / regress a stage | Confirm with mandatory reason (stored; feeds calibration, framework §9.3) |
| Thesis weight/gate/threshold edit | Confirm showing re-score impact ("re-scores N companies") before apply |
| Override a registry-sourced field | Mandatory reason; original value + provenance retained and displayed (AI charter §3.1) |
| Delete (thesis, saved view, pipeline item) | Confirm dialog; bulk delete requires typing the count |

### 1.3 Optimistic-update allowlist

Only: alert read/unread, watch/unwatch toggle, kanban reorder *within* a stage, saved-view rename, note autosave (with saved-state indicator). Everything else shows a pending state until the server acknowledges. Failures roll back visibly with a retry affordance — never silently.

---

## 2. Information architecture

Persistent left sidebar, fixed order, exactly these eight items. Adding a top-level item requires removing one (hard cap 8). Watchtower shows an unread-count badge. At ≥1280px the sidebar shows icon + label; 768–1279px it collapses to an icon rail with tooltips; below 768px nothing may break, but optimization is not required (tablet 768px is the support floor).

| # | Item | Route | Purpose | Primary action |
|---|---|---|---|---|
| 1 | Dashboard | `/` | Morning briefing: new Tier A/B arrivals, unread alerts, pipeline summary with stage aging, data-health strip (last sync, coverage, connector errors) | Triage what changed → jump to Screener/Watchtower |
| 2 | Screener | `/screener` | The core: filterable, ranked company table per thesis (§3) | Open a company; add to pipeline |
| 3 | Companies | `/companies` | Full ingested universe, including unranked, parked (`stand_out_fail`), and disqualified — always with the reason | Open a profile |
| 4 | Theses | `/theses` | Buy-box configs: bands, geography/sectors, weights, gates/screens; version history | Create/edit thesis (re-score confirm per §1.2) |
| 5 | Pipeline | `/pipeline` | Kanban over the canonical stages `identified → researched → contacted → in_dialogue → loi → diligence → closed / passed` (db schema) | Advance a deal (gated per §1.2) |
| 6 | Watchtower | `/watchtower` | Alert inbox for monitoring triggers (framework §9.2): new filings, officer changes, listing matches, insolvency, score changes, sync events | Triage alert → open affected company/factor |
| 7 | Valuation | `/valuation` | Deal calculator over `DealInputs`/`DealOutputs` (price, DSCR, MOIC, IRR); scenario A/B compare; DSCR < 1.3 renders a warning (ma-domain sanity rule) | Model a deal; attach to a pipeline item |
| 8 | Settings | `/settings` | Connectors + sync runs, AI provider/model pins + fallback status, data health, appearance | Run/configure a connector |

**Company profile** (`/companies/[id]`) is the hub every surface links into. Tabs: Overview (MetricStats + score card), Score & evidence (full DealScore → dimension → pillar → factor tree), Financials (per-year table, estimates with intervals, filings), People & ownership (GDPR-minimized officers), Signals & flags, Documents (dossiers/letters). Persistent action row: Add to pipeline · Generate dossier · Model valuation · Open registry source (`registryUrl`).

**Canonical cross-links (must exist):** screener row → profile / quick-add to pipeline / per-cell evidence; profile → pipeline, dossier, valuation (prefilled), raw filings; watchtower alert → company *and* the affected factor's evidence; pipeline card → profile, dossier, valuation, outreach draft; dashboard modules → the filtered view that produced them. Every cross-link lands on the specific entity, never a generic list.

---

## 3. Screener specification

- **S1 — Layout.** Left `FilterRail` (collapsible; drawer below 1024px), toolbar (thesis selector, column-set tabs, saved views, search, density toggle), `DataTable` below. Sticky table header; company-name column pinned left.
- **S2 — Row contract.** One row = one company: name + country code, `ScoreBadge` (DealScore + tier), AQ/CP/SO mini-bars (three stacked micro-bars, fixed order, neutral fill, hatched when that dimension's DC < 0.5), `ConfidenceIndicator`, column-set metrics, `FlagChip`s (highest-severity first, max 2 + overflow count). Fixed row heights: 40px default, 32px compact — required for virtualization and zero layout shift.
- **S3 — Column sets by task.** Tabs switch column sets; DealScore + DC are pinned in all sets and non-removable. Sets: **Overview** (est. EBITDA, employees, region, industry, top flags), **Financial** (revenue, EBITDA + interval, margin vs peers, trend, equity ratio, leverage/pension flags), **Succession** (owner age bracket, tenure, successor signal, for-sale signal + freshness, stagnation, channel), **Stand-out** (patent families, R&D signals, certifications, niche leadership, story score, resonance). Users may add/remove non-pinned columns; the customization persists with the saved view.
- **S4 — Sorting.** Every column header sorts (click toggles asc/desc, visible direction indicator). Default sort: DealScore desc. Single-column sort only — multi-sort is hidden complexity (U1).
- **S5 — Faceted filters.** FilterRail facets show live result counts per option, computed against the other active facets. Filters: thesis, tier, country, industry (NACE prefix), size bands, score/DC ranges, flag presence, factor-level facets per column set. Active filters render as removable chips above the table. Zero-result states keep chips visible (U4).
- **S6 — URL state.** Filter, sort, column set, view, and search state serialize to `searchParams`; the page must be fully reproducible from its URL (shareable, back-button-safe — ui-feature skill). History: push on commit, replace while typing. Unknown params are ignored, never fatal.
- **S7 — Saved views.** A saved view = named snapshot of S6 state, scoped per thesis. Renameable, deletable (confirm), shareable as URL.
- **S8 — Bulk actions.** Checkbox + `x` selection with shift-range; floating action bar shows count and offers: add to pipeline, park with mandatory reason, re-score, export CSV, watch. No bulk outreach, ever (AI charter). Bulk actions on >25 rows confirm with the count.
- **S9 — Performance.** Filtering, sorting, and counting execute in SQL — never in client arrays. Rows virtualize above 100 rendered items; the table must stay responsive at 10k+ result sets. Result counts come from `COUNT` queries. Filter input debounces 250ms.
- **S10 — Row expansion.** `e`/chevron expands an inline score breakdown (dimensions → pillars with contributions) without leaving the list; from there each factor opens its `EvidencePopover` (U2 levels 2–3).

---

## 4. Visual language

### 4.1 Themes

Dark is the default theme (professional terminal feel); light is fully supported and switchable in Settings → Appearance. Implementation: raw values on `:root` (dark) overridden under `[data-theme="light"]`, mapped to utilities via `@theme inline` in `src/app/globals.css`. This **replaces** the scaffold's `prefers-color-scheme` media query (initial preference may seed the default once, but the attribute is the single source of truth). Both themes ship from the first UI PR; every PR is verified in both (§7).

### 4.2 Typography

Interface font: **Geist Sans**; mono: **Geist Mono** (both already loaded in `layout.tsx` as `--font-geist-sans` / `--font-geist-mono` — keep). Body rule in `globals.css` must use the token, not Arial.

| Token | Size / line | Use |
|---|---|---|
| `text-xs` | 12 / 16px | Provenance meta, SourceTag, axis labels |
| `text-sm` | 13 / 18px | Table body, dense lists |
| `text-base` | 14 / 20px | UI default: forms, nav, prose |
| `text-lg` | 16 / 24px | Section headings, card titles |
| `text-xl` | 20 / 28px | Page titles |
| `text-2xl` | 24 / 30px | MetricStat hero values |

Rules: **all numeric data renders with `tabular-nums`** (Geist supports `tnum`) — tables, MetricStats, scores, intervals; no exceptions. Numbers right-align in table columns. Geist Mono for registry keys/ids (`HRB 123456`, `NO:911577240`), country codes, and raw evidence payloads. Minimum rendered size 12px. No font weights above 600 in data contexts.

### 4.3 Spacing, radius, elevation

- Spacing: Tailwind 4px scale; page-level rhythm restricted to 4/8/12/16/24/32/48/64. Controls: 32px height default (36px in spacious forms). No arbitrary values (`w-[347px]`) unless matching an external constraint (ui-feature skill).
- Radius tokens: `--radius-sm: 4px` (inputs, chips, table controls), `--radius-md: 6px` (buttons, cards — default), `--radius-lg: 10px` (modals, popovers), `9999px` (pills: StagePill, FlagChip, tier chip). Nothing else.
- Elevation: in dark theme, elevation is expressed by surface steps + borders, with at most two shadow tokens: `--shadow-1: 0 4px 12px rgb(0 0 0 / 0.4)` (popovers/menus), `--shadow-2: 0 8px 30px rgb(0 0 0 / 0.5)` (modals). Light theme: same tokens at 0.10/0.18 alpha. No other shadows.

### 4.4 Color system

Semantic tokens (dark / light). All UI color goes through these; raw palette values in JSX are rejected.

| Token | Dark | Light | Use |
|---|---|---|---|
| `bg-base` | `#09090b` | `#ffffff` | App background |
| `surface-1` | `#18181b` | `#fafafa` | Cards, panels, rail |
| `surface-2` | `#27272a` | `#f4f4f5` | Popovers, sticky headers, hover rows |
| `border-subtle` / `border-strong` | `#27272a` / `#3f3f46` | `#e4e4e7` / `#d4d4d8` | Dividers / interactive borders |
| `fg` / `fg-muted` / `fg-faint` | `#fafafa` / `#a1a1aa` / `#71717a` | `#18181b` / `#71717a` / `#a1a1aa` | Text hierarchy |
| `accent` | `#60a5fa` | `#2563eb` | Links, focus ring, selection, primary buttons |

**Score ramp (keyed by tier, cooling from emerald to neutral):**

| Tier | Dark | Light | Meaning |
|---|---|---|---|
| A (≥75) | emerald `#34d399` | `#059669` | Hot — immediate outreach |
| B (60–74) | teal `#2dd4bf` | `#0d9488` | Priority queue |
| C (45–59) | sky `#38bdf8` | `#0284c7` | Monitor / nurture |
| D (<45) | zinc `#a1a1aa` | `#71717a` | Parked |

**Risk colors — the warm band is reserved exclusively for engine-detected risk:** gate/red-flag = red `#f87171`/`#dc2626`; cap = orange `#fb923c`/`#ea580c`; warning = amber `#fbbf24`/`#d97706`. Red also covers errors and destructive buttons — nothing else, never decorative. Corollary: **trend deltas are not red/green-coded**; they render as signed numbers in neutral ink, and severity appears only when the engine emits a flag. A warm chip in a table therefore always means "the platform found a problem". Tier colors never use the warm band, so tiers and risk are never confusable.

**Confidence rendering:** every score embeds a `ConfidenceIndicator` (4 levels: ≥0.75, 0.50–0.74, 0.35–0.49, <0.35 = "insufficient — in enrichment", framework D1). Values backed by confidence < 0.5 render in `fg-muted` with a dashed underline; estimate bars/mini-bars use a 45° hatch fill. Low confidence is *never* expressed by hiding the value, and never by opacity below AA contrast.

**Accessibility:** color is never the only channel — tier chips carry the letter, flags carry an icon + label, deltas carry signs. Text contrast ≥4.5:1, UI element contrast ≥3:1, in both themes. Icons: `lucide-react` only, 16px in data contexts, always with an accessible label.

### 4.5 Financial formatting

All formatting goes through `src/lib/format.ts` helpers — components calling `Intl`/`toLocaleString` directly are rejected.

| Rule | Format |
|---|---|
| Currency, dense contexts | Compact, 1 decimal, symbol + explicit unit: `€4.7M`, `€950K` |
| Currency, detail views + evidence | Full precision with thousand separators: `€4,720,000` |
| Converted values | `≈` prefix (`≈€2.1M`), original currency + fx basis in the evidence popover |
| Missing value | `—` (em dash). Never `0`, blank, or `N/A` |
| Estimates | Value + `est.` marker; interval as range one interaction away; rung/method in evidence. AI-narrated estimates carry the literal label "Estimate — not a valuation" (AI charter §2.3) |
| Ranges | En dash, no spaces: `€0.9M–€1.6M` |
| Percentages | One decimal: `19.6%`; signed deltas with unit: `+6%/y` |
| Multiples | `4.5×` (multiplication sign) |
| Scores / DC | Integers 0–100 / two decimals (`0.63`) |
| Fact dates | Absolute (`5 Mar 2024`); report period always shown with financials |
| System freshness | Relative (`3d ago`) with absolute timestamp on hover; never imply real-time registry freshness |
| Country | ISO code in mono caps (`DE`); flag glyph optional beside it, never flag-only |

---

## 5. Component inventory

Reusable components live in `src/components/`; screens compose these — a feature building its own table, badge, or empty state where one exists here is rejected. Check the actual folder before creating anything (ui-feature skill).

| Component | Purpose | Binding usage rules |
|---|---|---|
| `ScoreBadge` | DealScore + tier chip | Tier color from §4.4 only; always paired with `ConfidenceIndicator`; opens score breakdown (U3). Sizes sm/md/lg |
| `ConfidenceIndicator` | DC at a glance | Fixed thresholds (§4.4); exact DC value on hover; mandatory beside every score |
| `EvidencePopover` | Factor evidence (framework §7.5) | Renders value, score, weight, effective weight, contribution, reason, flags, provenance; contains `SourceTag`(s) + raw-source link; lazy-loaded; the *only* evidence renderer |
| `CompanyCard` | Compact company summary (dashboard, pipeline, watchtower) | Name, geo, industry, `ScoreBadge`, top flags; links to profile; renders only stored fields |
| `DataTable` | The table primitive | Sticky header, virtualization, fixed row heights, column sets, sortable headers, roving focus, `j/k/x/e` keys, bulk selection; all lists of entities use it |
| `FilterRail` | Faceted filters | Live counts per option, collapsible groups, active-filter chips, syncs URL state (S5–S6) |
| `StagePill` | Pipeline stage | Canonical stages only; neutral palette, `closed` = tier-A emerald, `passed` = zinc; never warm colors (a passed deal is not an error) |
| `MetricStat` | Labeled metric | Label, value (`tabular-nums`), unit, optional signed delta + interval + `est.`; provenance via `EvidencePopover` |
| `SourceTag` | Provenance chip | Source name + fetched-at (relative, absolute on hover) + followable ref link; mono font; mandatory wherever a datum renders outside a table (skill: provenance on every field) |
| `EmptyState` | No-data states | Icon + one sentence *why* + one action; mandatory shape for every empty/zero/error-adjacent state (U4) |
| `SkeletonRow` | Loading states | Exact dimensions of the loaded row/card it replaces; subtle shimmer; no spinner-only full-page loads |
| `FlagChip` | Gate/cap/warning | Severity color per §4.4 + icon + label; opens the flag's evidence; gates render before caps before warnings |
| `ConfirmDialog` | Consequential actions (§1.2) | Restates target + impact; action-named buttons; type-to-confirm variant for bulk-destructive |

---

## 6. Quality gates — per-UI-PR checklist

A UI PR merges only when every line is checkably true:

1. All states designed and reachable: loading (skeletons), empty (`EmptyState` with why + action), error (with retry), partial-data (missing fields as `—`, low confidence muted — never dropped rows).
2. Every action keyboard-reachable; focus visible; `j/k`, `Enter`, `Esc`, palette entries wired for new list surfaces; new shortcuts registered in the `?` overlay.
3. Zero layout shift: fixed row heights, skeletons dimensionally identical, no content jumping on data arrival.
4. Every displayed datum's provenance reachable (`SourceTag` / `EvidencePopover`); every score/estimate opens its evidence; estimates show `est.` + interval.
5. Consequential actions guarded per §1.2; optimistic updates only from the §1.3 allowlist.
6. No new one-off colors, spacings, radii, shadows, or font sizes — tokens in `globals.css` only; no raw palette values in JSX.
7. Responsive: fully usable at 768px (tablet); sidebar/rail collapse behavior intact; verified in dark *and* light.
8. All numbers via `src/lib/format.ts`; `tabular-nums` on numeric data; right-aligned numeric columns.
9. Screener-class views: state in URL, reproducible from URL alone; SQL-side filter/sort/count; virtualized past 100 rows.
10. AI-rendered content shows its required labels (deterministic fallback, "Estimate — not a valuation", insufficient-data states) per the AI charter.
11. No personal data beyond minimization (U10); no sample/placeholder company data anywhere.
12. Reused `src/components/` primitives instead of new one-offs; anything new that two screens need lives there, typed from `src/lib/types.ts`.
