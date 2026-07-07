# DealDigga Business-Evaluation Framework

| | |
|---|---|
| Status | Canonical spec — v1.0-draft |
| Date | 2026-07-07 |
| Implements into | `src/scoring/` (see `.cursor/skills/scoring-engine-change`) |
| Scope | Everything the platform scores when ranking acquisition targets |
| Out of scope | India listing/exchange compliance (product decision 2026-07-07 — see Appendix B), anything requiring post-contact data (Appendix A) |

This document defines every factor DealDigga evaluates, how each is measured from public data, how factors roll up into one ranked `DealScore`, and how scores drive the lead funnel. It is the contract between data connectors (what to collect), the scoring engine (what to compute), and the UI (what to explain).

---

## 1. Purpose and design principles

### 1.1 The three questions

Every target is scored jointly on three questions, plus a qualifier:

1. **Is this a great business to own?** → `AcquisitionQuality` (AQ)
2. **Will this lead actually close?** → `CloseProbability` (CP)
3. **Does this company stand out?** Is it a genuinely good idea — innovative or engineering-driven, differentiated, defensible, exciting to public-market investors? → `StandOutQuality` (SO)
4. **How much do we actually know?** → `DataConfidence` (DC), which qualifies the score and is never itself "the score".

The acquirer's strategy: buy excellent DACH/EU companies at disciplined multiples, then take them to public markets via existing listing infrastructure. The platform's job ends at "excellent, closeable, stands out" — listing execution is handled downstream (Appendix B).

### 1.2 Design principles

- **Public-data-first.** Every factor in the automated model must be derivable from publicly available sources pre-contact. Factors that require the seller's cooperation (actual P&L detail, contracts, customer lists) are *not* scored; they live in the post-LOI checklist (Appendix A).
- **Explainability is mandatory.** Every score carries an evidence trail: signal id, raw inputs, provenance (source + reference + fetch time), weight, contribution, and a human-readable reason. A score without evidence is a bug. (Matches the existing scoring-engine contract.)
- **Missing data never counts as zero.** A missing input excludes the factor, renormalizes weights across factors that have data, and reduces confidence in proportion to the missing weight. Absence of data must never silently drag a score down — it drags *confidence* down.
- **No double counting.** Each underlying fact is owned by exactly one factor (§2.6). The same fact may legitimately answer different questions in different dimensions only when the *facts* differ (e.g. financial trend vs headcount trend).
- **Determinism.** Scoring is a pure function of `NormalizedCompany + Thesis + asOf date`. No clock reads, no network, no DB, no AI calls inside scoring. AI-derived classifications arrive as pre-populated, provenance-tagged fields.
- **Estimates are labeled estimates.** Profit and revenue are frequently *estimated* for DACH targets (§3.1.1). Estimates carry intervals and reduced confidence; the UI must never present them as valuations.

### 1.3 Data availability classes

Every factor is tagged with how its inputs are obtainable:

| Class | Meaning | Confidence ceiling | Examples |
|---|---|---|---|
| **A** | Structured public record: registries, official filings, official databases | high (0.85–0.95) | Handelsregister officers, Bundesanzeiger accounts, EPO patents |
| **B** | Public web inference: websites, job postings, press, directories, model classification | medium (0.35–0.75) | recurring-revenue share, customer concentration proxy, niche leadership |
| **C** | Post-contact only: requires seller cooperation or diligence access | not scored | actual customer list, change-of-control clauses, quality of earnings |

Class C items are excluded from the automated model entirely and enumerated in Appendix A, each mapped to the automated factor it later confirms or corrects.

### 1.4 Relationship to existing engine concepts

The current engine defines three outputs: fit score, likelihood-to-sell, confidence. This framework extends that surface:

| Existing concept | Becomes |
|---|---|
| Fit score (buy-box match) | Hard gates (§7.2) + `AcquisitionQuality` |
| Likelihood-to-sell | `CloseProbability` (superset: succession signals + deal dynamics) |
| Confidence (0–1) | `DataConfidence`, same semantics, now with a defined formula (§6) |
| — new — | `StandOutQuality` |
| — new — | `DealScore` composite for ranking (§7) |

Signal ids below are the registry ids the engine should declare (one declaration per signal: id, inputs, direction, weight).

---

## 2. Score architecture

### 2.1 Roll-up

```
factor scores (0–100)
  └─ pillar score   = Σ (factor weight × factor score)     [weights renormalized over available factors]
       └─ dimension score = Σ (pillar weight × pillar score)
            └─ DealScore_raw = 0.40·AQ + 0.30·CP + 0.30·SO
                 └─ DealScore = DealScore_raw × (0.5 + 0.5·DC)      [DC ∈ 0..1]
```

CP and the SO pillars use factor→dimension and factor→pillar roll-ups respectively; AQ has five pillars. All weights are thesis-overridable (§7.4); the numbers in this document are the calibrated v1 defaults.

### 2.2 Normalization and anchors

Every factor maps its raw metric to 0–100 via **piecewise-linear anchors**, written as `value → score` pairs, clamped at the ends. Direction is implied by the anchors (monotonic up, monotonic down, or band-shaped). Example:

```
cp.owner_age anchors: 48→10, 55→50, 60→90, 64→100, 72→100, 80→80
```

Categorical factors use scored ladders (explicit category → score tables). LLM-assisted classifications must use a written rubric, output the category *plus* the facts relied on, and both are stored as evidence.

### 2.3 Missing data

Per the engine contract: exclude the factor, renormalize remaining weights within the pillar (or dimension for CP), and feed the missing weight into DC (§6.3). If more than 40 % of a dimension's total weight is missing, the dimension is marked `LOW_COVERAGE` and the lead is routed to the Enrich stage instead of being ranked (§9).

Interval-valued estimates (e.g. profit estimated from a balance sheet) are scored at the point estimate; gates evaluate the *interval* (a gate fires only if the entire interval is on the failing side).

### 2.4 Red flags: gates, caps, warnings

Three severities, all evidence-carrying and all surfaced in the UI:

| Severity | Effect | Example |
|---|---|---|
| **Gate** | `status = disqualified`, DealScore not computed | active insolvency proceedings |
| **Cap** | clamps a factor, pillar, or dimension to a maximum | pension provisions > 1× profit → `aq.fin.leverage_liabilities` ≤ 40 |
| **Warn** | no score effect; shown on the lead and in outreach prep | possible export-control (AWV) review |

Gates are listed in §7.2; caps and warnings are defined per factor in the tables below (column "Red flags").

### 2.5 Factor id and registry conventions

- Ids: dotted lowercase, `dimension.pillar.factor` (`aq.fin.profit_level`) or `dimension.factor` for CP (`cp.owner_age`).
- One declaration per signal in the scoring registry: id, inputs, anchors/ladder, direction, weight, availability class, red-flag rules.
- Weights within a pillar sum to 1.00; pillar weights within a dimension sum to 1.00; dimension weights sum to 1.00. Central normalization rebalances when a thesis overrides a subset.

### 2.6 Fact-ownership table (no double counting)

Facts that could plausibly feed several factors are assigned exactly one owner:

| Underlying fact | Owning factor | Explicitly NOT re-scored in |
|---|---|---|
| Officer birth year / age | `cp.owner_age` | AQ (owner-dependency uses *role structure*, not age) |
| Financial trend (P&L series) | `aq.fin.profit_trend` | CP (which uses *headcount* stagnation instead) |
| Headcount trend | `cp.stagnation` | AQ workforce (which uses composition, not trend) |
| Patents (existence, quality) | `so.tech.*` | AQ durability (which uses qualification barriers, not IP) |
| Margin level vs peers | `aq.fin.margin_vs_peers` (doubles as realized pricing power) | SO (no separate "pricing power" factor) |
| Niche leadership evidence | `so.diff.niche_leadership` | AQ market |
| Cap-table complexity | `aq.legal.structure_cleanliness` | CP (negotiation complexity is *not* separately scored) |
| Owner-dependency structure (sole GF, no Prokura) | `aq.ops.owner_dependency` | CP succession factors use age/tenure/successor-absence, not role concentration |

Note the deliberate tension this preserves: an owner-dependent business scores *worse* on AQ (harder to transfer) and its 63-year-old owner scores *better* on CP (more likely to sell). Both are true; they answer different questions and use different facts.

---

## 3. Dimension AQ — AcquisitionQuality (weight 0.40)

Is this a great business to own at the buy-box price? Five pillars:

| Pillar | Id prefix | Weight in AQ |
|---|---|---|
| Financial quality | `aq.fin` | 0.45 |
| Durability & switching costs | `aq.dur` | 0.15 |
| Market | `aq.mkt` | 0.15 |
| Operations & transferability | `aq.ops` | 0.15 |
| Legal & risk | `aq.legal` | 0.10 |

### 3.1 Financial quality (`aq.fin`, 0.45)

#### 3.1.1 The DACH disclosure reality (read first)

Financial factors depend on what is actually published. Under HGB §267/§267a size classes:

- **Micro / small companies** (roughly: revenue ≤ €15 M, balance-sheet total ≤ €7.5 M, ≤ 50 employees — two of three): file condensed balance sheets, usually **no P&L**. Revenue and profit must be estimated.
- **Medium** (up to ~€50 M revenue): full accounts with P&L and notes, statutory audit; **no cash-flow statement required**.
- Filings lag fiscal-year end by **12–18 months** by design. Freshness is therefore measured against the expected filing cadence, not wall-clock age (§6.2).

**Profit-estimation ladder** — when no P&L is published, `aq.fin.profit_level` uses the best available rung, with confidence and interval width degrading down the ladder:

| Rung | Method | Base confidence | Interval |
|---|---|---|---|
| 1 | Published P&L (medium+ companies) | 0.90 | tight |
| 2 | Net income inferred from equity movement: `equity_t − equity_(t−1) + estimated distributions` | 0.50 | wide (distributions unknown → bounds) |
| 3 | Sector margin × revenue estimate (revenue from headcount × sector revenue/employee, WZ-code cohort) | 0.30 | very wide |

The chosen rung, its inputs, and the interval are all part of the evidence trail. The buy-box metric is **adjusted EBITDA** (SDE for targets under ~€1 M earnings, per the M&A domain conventions); pre-contact, "adjusted" means "reported/estimated, un-normalized" and is labeled as such.

#### 3.1.2 Factors

| Id / weight | What it measures | Primary public sources | Scoring (anchors / ladder) | Red flags | Class |
|---|---|---|---|---|---|
| `aq.fin.profit_level` · 0.18 | Estimated adjusted EBITDA (or SDE) vs thesis band `[P_min, P_max]` | Bundesanzeiger/Unternehmensregister accounts; estimation ladder above | Band-shaped: at band center →100, at band edges →80, 0.7×P_min →55, 0.5×P_min →30, ≥1.5×P_max →60 (affordability decay) | Interval entirely < 0.4×P_min → **Gate G3** | A/B |
| `aq.fin.profit_trend` · 0.12 | 3–5 y profit (fallback: revenue) trajectory and volatility | Same, multi-year series | CAGR ≥ +10 %/y stable →100, +5 % →78, flat →55, −5 % →30, ≤ −15 % →0 | 2 consecutive declining years → cap AQ ≤ 60 | A |
| `aq.fin.margin_vs_peers` · 0.12 | EBIT/EBITDA margin percentile in WZ-code + size cohort; margin *stability* through the 2021–23 cost shocks as realized pricing power | Accounts + cohort statistics built from all ingested filings (Destatis/Eurostat sector data as fallback) | p90 →100, p75 →80, p50 →50, p25 →20; stability through cost-shock years adds up to +10 | < p10 → warn "structurally disadvantaged" | A |
| `aq.fin.revenue_quality` · 0.12 | Recurring/contracted share: aftermarket, service contracts, consumables, spares, rental vs one-off projects | Website structure (service/spares/rental pages), sector base rates; LLM classification with rubric | Ladder: ≥60 % recurring →100, meaningful aftermarket (~30 %) →65, mixed →50, pure project/job-shop →15 | — | B |
| `aq.fin.cash_conversion` · 0.08 | Profit-to-cash proxy: receivable/inventory days vs sector, when P&L present; no cash-flow statement exists for most targets | Balance sheet + P&L | conversion proxy ≥85 % →100, 70 % →62, 60 % →50, <40 % →10 | <30 % → warn "cash trap" | A/B |
| `aq.fin.working_capital` · 0.08 | (Inventory + receivables − payables) / revenue vs sector median; trend | Balance sheets, cohort medians | ≤p25 →90, median →50, ≥p75 →20 | worsening 3 y in a row → warn | A |
| `aq.fin.capex_intensity` · 0.08 | Maintenance-capex burden: fixed-asset additions/depreciation ratio and asset age (accumulated depreciation share) from the Anlagenspiegel (fixed-asset schedule in notes) | Accounts notes | additions/depr ~1.0 with asset age <60 % →75; asset-light →90 | asset age >75 % depreciated → deferred-capex flag, cap factor ≤30 | A |
| `aq.fin.customer_concentration` · 0.10 | Estimated top-customer share; pre-contact this is an inference | Reference-customer logos/case studies (count, diversity), end-market structure base rates (e.g. automotive Tier-2 → concentrated), public-tender dependence | est. top customer <10 % →100, 10–25 % →60, 25–40 % →30, >40 % →10 | est. >40 % → cap AQ ≤ 65 + post-LOI item | B (→C confirm) |
| `aq.fin.supplier_dependency` · 0.05 | Single-source exposure: exclusive distributorships, key-material dependence (castings, semiconductors), geographic sourcing risk | Website ("exklusiver Vertriebspartner"), sector base rates | low →80, moderate →55, structural single-source →20 | — | B |
| `aq.fin.leverage_liabilities` · 0.07 | Equity ratio, visible bank debt, **pension provisions** (classic German hidden liability), shareholder loans | Balance sheet + notes | equity ratio ≥45 % and pensions <0.5× profit →95; equity 25 % →50; equity <15 % →10 | pensions > 1× profit → cap factor ≤40; equity <15 % → warn | A |

Weights sum: 0.18+0.12+0.12+0.12+0.08+0.08+0.08+0.10+0.05+0.07 = 1.00.

### 3.2 Durability & switching costs (`aq.dur`, 0.15)

How defensible is the *cash flow* for its owner? (Differentiation and IP as a story belong to SO; this pillar measures lock-in.)

| Id / weight | What it measures | Primary public sources | Scoring | Red flags | Class |
|---|---|---|---|---|---|
| `aq.dur.switching_costs` · 0.40 | Requalification barriers: certified-into-platform (aerospace/medical/rail), customer audits, design-in components, tooling held for customers | Certifications (§5.2), website qualification statements, sector norms | Ladder: design-in/certified into customer platforms →90–100, spec'd custom parts →60, catalog-substitutable →25, commodity job-shop →10 | commodity ladder rung → warn "price-taker" | B |
| `aq.dur.installed_base` · 0.35 | Installed base generating aftermarket demand: spares catalogs, service obligations, fleet in the field | Spare-parts shops, service pages, "über X Anlagen im Einsatz" claims (corroborated) | large documented base →90, some →60, none/irrelevant →30 | — | B |
| `aq.dur.contract_visibility` · 0.25 | Multi-year framework agreements, OEM partnerships, awarded public tenders with durations | Press releases, tender databases (TED), partner pages | evidenced multi-year →85, partnerships claimed →55, none visible →40 (neutral-low, absence ≠ absence of contracts) | — | B |

### 3.3 Market (`aq.mkt`, 0.15)

| Id / weight | What it measures | Primary public sources | Scoring | Red flags | Class |
|---|---|---|---|---|---|
| `aq.mkt.size_headroom` · 0.20 | Niche TAM estimate vs company revenue (headroom multiple) | Sector reports (VDMA, ZVEI), Destatis/Eurostat production stats, model estimate | TAM ≥20× revenue →90, 10× →70, 5× →50, <2× →15 | <2× and low fragmentation → warn "ceiling" | B |
| `aq.mkt.growth` · 0.25 | Sector growth rate (3–5 y CAGR of the niche, not GDP) | Same | ≥8 % →100, 5 % →75, 3 % →55, 0 % →35, negative →10 | structurally declining sector → warn | B |
| `aq.mkt.fragmentation` · 0.20 | Roll-up potential: count of active DACH companies in same WZ code + size band — derivable directly from ingested registry data | Registry-derived cohort counts | >200 similar targets →90, 50–200 →70, oligopoly beside giants →30 | — | A |
| `aq.mkt.cyclicality` · 0.20 | End-market beta: construction/automotive-ICE heavy → cyclical; medical/defence/infrastructure-maintenance → stable | End-market mix classification from website/references | counter-cyclical/stable mix →85, balanced →60, single cyclical end-market →25 | pure automotive-ICE exposure → cap pillar ≤ 50 | B |
| `aq.mkt.regulatory_exposure` · 0.15 | Net regulatory position: regulation as burden (CBAM, REACH costs) vs regulation as moat (MDR, certification regimes); subsidy dependence | Sector mapping, funding databases | regulation-as-moat →85, neutral →60, cost-heavy exposure →35 | >30 % revenue tied to an expiring subsidy regime → warn | B |

### 3.4 Operations & transferability (`aq.ops`, 0.15)

Can the business run without its current owner? (Key-person risk is expressed through the first two factors; no separate factor, to avoid triple counting.)

| Id / weight | What it measures | Primary public sources | Scoring | Red flags | Class |
|---|---|---|---|---|---|
| `aq.ops.owner_dependency` · 0.30 | Role concentration: owner is sole GF, no Prokura granted, owner is sole inventor on all patents, owner is the named contact for sales/technical matters | Handelsregister (GF/Prokura), EPO/DPMA inventor fields, website team/contact pages | Inverted ladder: distributed leadership →90, owner-led with deputies →60, owner sole GF + sole signatory →35, + sole inventor + sole contact →10 | bottom rung → cap AQ ≤ 70 + warn "transferability" | A/B |
| `aq.ops.management_depth` · 0.25 | Second tier: non-family Prokuristen (registry), named department heads, LinkedIn org structure | Handelsregister, website, LinkedIn | ≥2 non-family senior officers →85, 1 →60, none visible →25 | — | A/B |
| `aq.ops.workforce_resilience` · 0.25 | Renewal pipeline and skill risk: apprenticeship activity (Ausbildungsbetrieb), hiring activity, exposure to scarce occupations (BA Engpassanalyse match on posted roles), employer-review signals (volume/trend on Kununu, not just the rating) | IHK apprenticeship listings, job portals, BA shortage-occupation list, Kununu | active apprenticeships + healthy hiring →80, neutral →55, heavy exposure to shortage occupations with no pipeline →25 | — | B |
| `aq.ops.digital_maturity` · 0.20 | Systems: ERP/CAM/PLM named in job ads, online configurators/shops, web modernity, IT roles share | Job postings, website stack | modern ERP + digital sales channel →85, ERP only →60, paper-era signals →25 | — | B |

### 3.5 Legal & risk (`aq.legal`, 0.10)

| Id / weight | What it measures | Primary public sources | Scoring | Red flags | Class |
|---|---|---|---|---|---|
| `aq.legal.insolvency_compliance` · 0.30 | Insolvency history (company AND the owner's other companies), sanctions/embargo lists, transparency-register consistency | insolvenzbekanntmachungen.de, EU/OFAC sanctions lists, Transparenzregister, registry cross-links via officer identity | clean →95, historic insolvency of affiliated company →55, recent affiliated insolvency →25 | active insolvency → **Gate G1**; sanctions hit → **Gate G2** | A |
| `aq.legal.litigation_press` · 0.20 | Adverse litigation/press. German court records are anonymized and not systematically searchable — this factor is inherently weak pre-contact and scored conservatively | Press archives, trade press, warning-list databases | nothing adverse →70 (neutral-positive ceiling — absence of evidence is weak evidence), adverse credible reports →20 | credible fraud/major-litigation reports → cap AQ ≤ 50 | B |
| `aq.legal.environmental` · 0.25 | Site risk: emissions register entries, permit classes, sector base rates (galvanics, foundries, coating = high), contaminated-site (Altlasten) hints for owned property | Thru.de / EU PRTR, BImSchG permit registers, state Altlasten registers (coverage varies by Land) | low-risk sector/site →85, moderate (machining/coating) →55, high-risk sector on owned land →25 | high-risk + owned property → warn + mandatory post-LOI phase-I item | A/B |
| `aq.legal.licenses_concessions` · 0.15 | Dependence on permits/concessions and their behavior in a share deal; regulated activities incl. export-control-relevant products (AWG/BAFA licensing) | Permit registers, product classification, website | no license dependence →85, transferable-in-share-deal licenses →65, concession-dependent →35 | non-transferable critical license → cap AQ ≤ 55 | A/B |
| `aq.legal.structure_cleanliness` · 0.10 | Cap table: number of shareholders, minority holders, heirs' communities (Erbengemeinschaft), cross-holdings, silent partnerships | Gesellschafterliste (Handelsregister documents), group structure via registry cross-refs | sole shareholder →95, 2–3 aligned →70, fragmented/heirs' community →30 | Erbengemeinschaft on cap table → warn "consent complexity" | A |

---

## 4. Dimension CP — CloseProbability (weight 0.30)

Will this lead actually close at buy-box terms? Eight factors, no pillars. This is the superset of the engine's existing likelihood-to-sell.

| Id / weight | What it measures | Primary public sources | Scoring | Red flags | Class |
|---|---|---|---|---|---|
| `cp.owner_age` · 0.20 | Age of controlling owner-manager (store birth *year* only — GDPR minimization) | Handelsregister officer records (birth year) | 48→10, 55→50, 58→65, 60→90, 64→100, 72→100, 80→80 | — | A |
| `cp.tenure_founder` · 0.12 | Owner-managed duration (appointment date), founder-led, company age ≥ 20 y | Handelsregister history | founder-led ≥25 y →90, 15 y →65, <8 y →25 | — | A |
| `cp.no_successor_visible` · 0.13 | Absence of a visible successor: no younger same-surname officer or shareholder, no recent junior GF appointment, no "junior" on team page | Handelsregister, Gesellschafterliste, website | no successor signals →75 (never 100 — private arrangements are invisible), ambiguous →50, younger family officer present →15 | new younger family GF appointed → alert "succession solved internally", re-rank | A/B |
| `cp.for_sale_signals` · 0.17 | Active sale intent: anonymized listing match on succession marketplaces (region + sector + size triangulation), M&A-advisor traces, "Nachfolger gesucht" in IHK/local press | nexxt-change.org, DUB.de, broker sites, IHK publications, press | strong triangulated listing match →95, weak match →65, advisor traces →55, none →35 | match is probabilistic — confidence, not score, carries the uncertainty | B |
| `cp.stagnation` · 0.08 | Harvest-mode signal: headcount flat/declining ≥4 y (headcount only — financial trend is owned by `aq.fin.profit_trend`) | Filings (employee counts in notes), job-posting volume history | flat ≥4 y →65, slight growth →50, aggressive growth →30 (growth-mode owners rarely sell cheap) | — | A/B |
| `cp.ask_realism` · 0.12 | If an ask is known (brokered deals): ask multiple vs thesis ceiling | Broker listing / teaser | ≤ ceiling →100, ceiling +20 % →55, ≥1.6× ceiling →10; unknown → null (most off-market leads) | ask > 2× ceiling → **Gate G4** | B |
| `cp.channel` · 0.08 | How the lead surfaced: brokered = proven willingness but competition; off-market with succession signals = quieter but colder | Listing presence vs proprietary sourcing | brokered listing →80, off-market + strong succession signals →60, cold →35 | — | B |
| `cp.regulatory_closing_risk` · 0.10 | Closing friction for a **non-EU (Indian) acquirer**: German FDI screening (AWV §55 sectoral review) for defence/dual-use/critical-infrastructure/semiconductor activities; merger control is usually irrelevant at this size (second domestic-turnover threshold) | Product classification vs AWV sector lists, export-control indications (BAFA), sector | no screening exposure →100, voluntary-filing gray zone →70, mandatory-notification sector →40, war-weapons-list adjacency →15 | mandatory sector → warn "expect +3–6 months to close"; never a gate — such deals close, slower | B |

Weights sum: 0.20+0.12+0.13+0.17+0.08+0.12+0.08+0.10 = 1.00.

Note the strategy tension made explicit: defence/dual-use exposure *raises* SO (hot story, §5) while *lowering* CP (screening friction). Both effects are real and priced separately; the composite resolves the trade-off transparently instead of hiding it.

---

## 5. Dimension SO — StandOutQuality (weight 0.30)

The differentiator dimension: is this a genuinely good idea — innovative or engineering-driven, defensible, and exciting to public-market investors? SO answers "would this company's story carry an equity raise", not "is it compliant to list" (the latter is out of scope, Appendix B).

SO also acts as the **stand-out screen**: the default thesis parks any lead with SO < 35 regardless of AQ/CP (§7.2), encoding the mandate that targets are *always* innovative or engineering-driven.

| Pillar | Id prefix | Weight in SO |
|---|---|---|
| Technology & IP substance | `so.tech` | 0.30 |
| Differentiation & niche leadership | `so.diff` | 0.30 |
| Equity story | `so.story` | 0.40 |

### 5.1 Technology & IP substance (`so.tech`, 0.30)

| Id / weight | What it measures | Primary public sources | Scoring | Red flags | Class |
|---|---|---|---|---|---|
| `so.tech.patent_portfolio` · 0.30 | Active patent families, jurisdictional breadth (EP + US + CN), utility models, filing recency | EPO OPS/Espacenet, DPMA register, WIPO | ladder: 0 active →20 (floor, not 0 — trade-secret strategies are legitimate), 1–2 families →55, 3–5 with breadth →80, >5 active incl. recent filings →95 | — | A |
| `so.tech.patent_quality` · 0.20 | Forward citations vs sector cohort, long-maintained families (annuities paid >10 y signal value), oppositions survived | EPO OPS citation + legal-status data | cohort-top citations →90, average →55, uncited/lapsing →30 | — | A |
| `so.tech.rnd_intensity` · 0.25 | R&D activity: public grants (ZIM, Horizon/CORDIS participation, state programs via Förderkatalog), capitalized development costs (HGB §248 option, visible in balance sheet), research collaborations (Fraunhofer, universities) | foerderportal.bund.de, CORDIS, accounts notes, institute project pages | multiple recent grants/collaborations →85, one signal →60, none →35 | — | A/B |
| `so.tech.engineering_talent` · 0.25 | Engineering share of workforce: technical/engineering share of job postings and LinkedIn role mix; degree-level technical roles; technical apprenticeships | Job portals, LinkedIn, careers page | ≥25 % engineering →85, 15 % →60, <8 % →25 | <8 % → warn "not engineering-driven" | B |

### 5.2 Differentiation & niche leadership (`so.diff`, 0.30)

| Id / weight | What it measures | Primary public sources | Scoring | Red flags | Class |
|---|---|---|---|---|---|
| `so.diff.product_uniqueness` · 0.30 | Own products vs contract work: proprietary product families and brands (trademark registry), configurators/catalogs, corroborated "only/first supplier of X" claims | EUIPO/DPMA trademarks, website, third-party trade press | own branded product platform →85, products + services mix →60, pure contract manufacturing/services →25 | uncorroborated superlative claims → score on corroborated evidence only | A/B |
| `so.diff.niche_leadership` · 0.30 | Position in the niche: anchor presence at leading trade fairs (exhibitor directories are public), association/directory standing, hidden-champion mentions, corroborated market-share claims | Trade-fair exhibitor lists (Hannover Messe, SPS, etc.), industry associations, business press | corroborated top-3-in-niche →90, established name →65, one of many →35 | — | B |
| `so.diff.technical_authority` · 0.20 | External recognition of engineering depth: standards-committee membership (DIN/VDE/ISO TC), technical publications and conference talks, innovation awards (TOP 100, iF, state prizes) | Committee rosters, publication databases, award lists | multiple authority signals →85, one →60, none →40 | — | B |
| `so.diff.certification_depth` · 0.20 | High-barrier certifications held: EN/AS 9100, ISO 13485, IATF 16949, Nadcap, DAkkS-accredited lab, ATEX, rail (IRIS) — each represents years of process investment competitors must replicate | Accreditation databases (DAkkS), certifier registers, website (corroborated) | ≥2 high-barrier certs →90, 1 →70, ISO 9001 only →45, none →25 | claimed but uncorroborated cert → score as absent, warn | A/B |

### 5.3 Equity story (`so.story`, 0.40)

The public-market lens: would investors *get it* and *want it*?

| Id / weight | What it measures | Primary public sources | Scoring | Red flags | Class |
|---|---|---|---|---|---|
| `so.story.clarity` · 0.25 | The **two-sentence test**: the pipeline generates a two-sentence pitch strictly from evidenced facts; a rubric scores specificity, differentiation, and customer value. The generated pitch and its supporting facts are stored as evidence. Companies whose pitch collapses into generic phrases ("full-service partner for…") score low | All evidence collected for the company; LLM generation + rubric scoring | specific, differentiated, fact-backed pitch →85–100; serviceable →55; generic/hedged →20 | — | B |
| `so.story.scalability` · 0.25 | Can the concept grow beyond its current shell: product-led (units) vs capacity-bound services, export share and multi-market proof, standardized platform vs fully bespoke, licensable IP | Export signals (site languages, foreign offices/reps, trade-fair footprint), product structure | product platform + proven exports →85, partially productized →60, local capacity-bound service →20 | — | B |
| `so.story.wow_vs_commodity` · 0.20 | Position on the commodity→frontier ladder | LLM classification with rubric over all evidence; conservative on hype | frontier technology →90–100, differentiated engineering →60–80, solid niche →40–55, commodity business →0–30 | — | B |
| `so.story.market_resonance` · 0.30 | Sector heat for the **target investor audience** — a thesis-configurable resonance profile (default profile: Indian public-market investors, given the acquirer's exit route). Scores thematic fit (defence & aerospace, electronics/EMS, semiconductors, energy transition, rail/infrastructure, automation/robotics, medtech), existence of well-understood listed comparables in the exit market, and policy tailwinds (import-substitution complementarity, China+1 supply-chain shifts). This is narrative resonance, **not** listing compliance | Curated sector-resonance table (maintained config data, refreshed quarterly), WZ/NACE mapping of the target | hot theme + clear comparables →90, warm →65, cold/unmappable →30 | resonance table staleness >2 quarters → confidence penalty, not score change | B |

Pillar weight checks: tech 0.30+0.20+0.25+0.25 = 1.00; diff 0.30+0.30+0.20+0.20 = 1.00; story 0.25+0.25+0.20+0.30 = 1.00.

---

## 6. DC — DataConfidence (multiplier)

DC ∈ [0, 1] measures how much of the score rests on solid, fresh, corroborated data. It qualifies the score; it never adds points.

### 6.1 Per-factor confidence

For each factor with data:

```
c_factor = base(source class) × method_modifier × freshness + corroboration_bonus   (capped at 1.0)
```

| Source | base |
|---|---|
| Issuing registry (Handelsregister, Firmenbuch, Zefix) | 0.95 |
| Official filing (Bundesanzeiger/Unternehmensregister accounts) | 0.90 |
| Official public database (EPO, CORDIS, PRTR, sanctions lists) | 0.90 |
| Curated aggregator (only when registry lacks the field) | 0.75 |
| Company self-published (website, careers page) | 0.65 |
| Third-party web/press | 0.60 |
| Single weak web signal | 0.45 |
| Model inference from proxies (estimation ladder rung 3, base-rate classifications) | 0.35 |

| Extraction method | modifier |
|---|---|
| Structured parse (API/XML) | ×1.00 |
| Deterministic extraction (tables, regex) | ×0.95 |
| LLM extraction of stated facts | ×0.85 |
| LLM classification/inference | ×0.70 |

Corroboration: +0.10 per additional *independent* source class agreeing, max +0.20. Aggregators corroborating their own upstream registry do not count. Precedence on conflict: issuing registry beats everything (matches the connector merge rule).

### 6.2 Freshness

Freshness decays by fact volatility, not uniformly:

```
freshness = 0.5 ^ (excess_age / half_life),  floor 0.20
```

| Fact type | Cadence expectation | Half-life beyond expectation |
|---|---|---|
| Registry facts (existence, officers, capital) | event-driven | 36 months |
| Annual accounts | fresh if the latest *expected* filing is on file (FY end + statutory ~12-month lag) | 12 months beyond expected availability |
| Web presence / certifications | — | 12 months |
| Job postings / hiring signals | — | 4 months |
| For-sale listings (marketplaces, brokers) | — | 2 months |

`excess_age` is age beyond the cadence expectation — an accounts filing that is the newest one that can legally exist is fully fresh even at 16 months old. This prevents the model from punishing the structural DACH filing lag twice.

### 6.3 Roll-up

```
DC_pillar    = Σ (original factor weight × c_factor)        // missing factors contribute 0
DC_dimension = Σ (pillar weight × DC_pillar)
DC           = 0.40·DC_AQ + 0.30·DC_CP + 0.30·DC_SO
```

Using *original* (not renormalized) weights means missing data reduces DC in exact proportion to the weight of what is missing — the engine's missing-data rule, made arithmetic. Interval-valued estimates additionally scale `c` down as the interval widens.

---

## 7. Composite DealScore

### 7.1 Formula and default weights

```
DealScore_raw = 0.40 · AQ + 0.30 · CP + 0.30 · SO          (each 0–100)
DealScore     = round( DealScore_raw × (0.5 + 0.5 · DC) )
```

| Dimension | Default weight | Rationale |
|---|---|---|
| AcquisitionQuality | 0.40 | The asset itself — quality mistakes are the expensive ones |
| CloseProbability | 0.30 | A perfect target that never sells is worth nothing to the pipeline |
| StandOutQuality | 0.30 | The mandate: only stand-out, story-worthy companies; also enforced as a screen (§7.2) |
| DataConfidence | multiplier 0.5 + 0.5·DC | Fully corroborated → no penalty; hypothetical (DC=0) → halved. DC < 0.35 → not ranked at all |

DC is deliberately a multiplier, not an additive term: a company we know little about is not a worse company, it is a worse-*known* company, and it should rank below equally-scored but well-evidenced leads while it queues for enrichment.

### 7.2 Gates and screens (evaluated before ranking)

| Id | Condition | Effect |
|---|---|---|
| G1 | Active insolvency proceedings (target or controlling owner's active companies) | disqualified |
| G2 | Sanctions/embargo list hit on company or beneficial owners | disqualified |
| G3 | Profit estimate interval entirely < 0.4 × thesis band floor | disqualified (out of buy-box) |
| G4 | Known ask > 2 × thesis multiple ceiling | disqualified (unbridgeable expectation) |
| G5 | Sector on thesis exclusion list | disqualified |
| S1 | SO < 35 (stand-out screen) | parked, `stand_out_fail` — reviewable, not deleted |
| D1 | DC < 0.35 or any dimension `LOW_COVERAGE` | routed to Enrich, not ranked |

All thresholds thesis-configurable. Gate hits carry evidence like any score.

### 7.3 Ranking tiers

| Tier | DealScore | Funnel meaning |
|---|---|---|
| A | ≥ 75 | Hot: immediate outreach slot |
| B | 60–74 | Priority outreach queue |
| C | 45–59 | Monitor / nurture; re-rank on triggers |
| D | < 45 | Parked with reason |

Reaching Tier A in practice requires both strong raw scores *and* high DC — an uncorroborated lead cannot be "hot". This is intentional: outreach capacity is the scarce resource.

### 7.4 Thesis overrides

Every weight, anchor threshold, gate parameter, and the resonance profile is configuration, versioned per thesis:

```yaml
thesis: dach-engineering-in-exit-v1
buybox:
  metric: adjusted_ebitda          # SDE below ~€1M earnings
  band_eur: [3_000_000, 6_000_000] # ≈ $5M center at configured fx
  multiple_ceiling: 5.0
  regions: [DE, AT, CH]
  sectors_include: [engineering, precision-manufacturing, automation, electronics]
  sectors_exclude: [gambling, tobacco, pure-trading]
fx:                                # config constants, refreshed and provenance-tracked
  eur_usd: 1.09
weights:
  dimensions: { aq: 0.40, cp: 0.30, so: 0.30 }
  aq_pillars: { fin: 0.45, dur: 0.15, mkt: 0.15, ops: 0.15, legal: 0.10 }
  # factor-level overrides allowed; central normalization rebalances
screens:
  stand_out_min: 35
  dc_min: 0.35
resonance_profile: in-public-2026   # pluggable if the exit market changes
```

Score results persist the framework version and thesis version they were computed with; changing either triggers re-scoring, never silent drift.

### 7.5 Explainability contract

Every factor instance in a score result:

```json
{
  "signalId": "cp.owner_age",
  "inputs": { "birthYear": 1962, "asOf": "2026-07-07" },
  "value": 63,
  "score": 95,
  "weight": 0.20,
  "effectiveWeight": 0.227,
  "contribution": 21.6,
  "confidence": 0.90,
  "reason": "Sole managing director born 1962 (63 at scoring date); prime succession window.",
  "provenance": [{
    "sourceId": "de-handelsregister",
    "ref": "HRB 123456, Amtsgericht Stuttgart — Geschäftsführer record",
    "fetchedAt": "2026-07-02T09:14:00Z",
    "method": "structured_parse"
  }],
  "flags": []
}
```

`effectiveWeight` is the post-renormalization weight actually applied (here: 0.20 / 0.88 because one CP factor was null). The UI renders the full tree: DealScore → dimensions → pillars → factors → evidence. Estimated values additionally carry `interval` and `estimationMethod`.

---

## 8. Worked example — reference buy-box

Thesis: `dach-engineering-in-exit-v1` above (€3–6 M adjusted EBITDA ≈ $5 M center, ≤ 5× multiple, DACH, engineering, Indian-public-markets resonance profile).

Target (fictional, for illustration): **Femtotec Präzisionsantriebe GmbH**, HRB (Amtsgericht Stuttgart). Precision servo-actuators and mechatronic drive modules for automation, semiconductor equipment, and aerospace OEMs. Revenue €24 M (FY2024 accounts, audited, published — medium size class), ~128 employees. Sole shareholder-GF born 1962, founder, in office since 1994; two non-family Prokuristen since 2018.

### 8.1 AcquisitionQuality — 72

Financial quality (pillar 0.45 → score 74):

| Factor | Input (evidence gist) | Score | w | c |
|---|---|---|---|---|
| profit_level | Adj. EBITDA est. €4.7 M from published P&L (ladder rung 1), inside band near center | 92 | .18 | .86 |
| profit_trend | 3 y P&L series: +6 %/y, low volatility | 78 | .12 | .85 |
| margin_vs_peers | 19.6 % EBITDA vs WZ-28 cohort median ~11 % (≈p85); margin held through 2021–23 cost shocks (+ stability bonus) | 92 | .12 | .80 |
| revenue_quality | Products + online spare-parts shop; est. ~20 % aftermarket (LLM classification) | 55 | .12 | .55 |
| cash_conversion | No cash-flow statement (medium GmbH exempt); receivable/inventory days vs sector → est. ~70 % | 62 | .08 | .50 |
| working_capital | WC/revenue 22 % vs sector median 25 % | 58 | .08 | .80 |
| capex_intensity | Anlagenspiegel: additions/depr 1.1, asset age 55 % | 65 | .08 | .80 |
| customer_concentration | ~30 reference customers across aero/semis/automation, no dominant logo (inference) | 68 | .10 | .45 |
| supplier_dependency | Standard components + in-house machining; castings single-region | 60 | .05 | .40 |
| leverage_liabilities | Equity ratio 58 %, no visible bank debt, pensions €1.1 M ≈ 0.23× EBITDA | 90 | .07 | .85 |

Other pillars (factor detail abbreviated to the drivers):

| Pillar | Score | Drivers |
|---|---|---|
| Durability (0.15) | 80 | EN 9100-certified into aerospace platforms, design-in components (85); ~30 k units field base + spares shop (75); contract_visibility null → weights renormalized .533/.467 |
| Market (0.15) | 68 | niche TAM ≈ €800 M vs €24 M revenue (70); automation sector ~6 % CAGR (75); ~90 similar DACH companies → roll-up possible (65); aero+semis mix, no ICE (60); mild export-control exposure (70) |
| Ops & transferability (0.15) | 60 | owner sole GF *but* two Prokuristen and owner is inventor on only 1 of 2 patent families (45); depth: 2 Prokuristen + named heads (70); Ausbildungsbetrieb, 8 apprentices, CNC-machinist shortage exposure (62); proAlpha ERP + CAM in job ads, online spares shop (68) |
| Legal & risk (0.10) | 75 | clean insolvency/sanctions (95); no adverse press (70, ceiling); machining + coating line on owned site (55); possible dual-use touchpoints on aero actuators (60); sole shareholder (95) |

`AQ = .45·74 + .15·80 + .15·68 + .15·60 + .10·75 = 72`

### 8.2 CloseProbability — 79

| Factor | Input | Score | w | c |
|---|---|---|---|---|
| owner_age | Born 1962 → 63 (registry) | 95 | .20 | .90 |
| tenure_founder | Founder-GF since 1994 (31 y) | 90 | .12 | .90 |
| no_successor_visible | No same-surname officers/shareholders; Prokuristen ~50s, non-family | 75 | .13 | .50 |
| for_sale_signals | nexxt-change listing match: Maschinenbau, Region Stuttgart, €20–25 M revenue, "Altersnachfolge" (triangulated, anonymized) | 85 | .17 | .55 |
| stagnation | Headcount 125→128 over 4 y ≈ flat | 65 | .08 | .70 |
| ask_realism | — no ask known → **null, excluded** | — | (.12) | 0 |
| channel | Off-market with strong succession signals | 60 | .08 | .60 |
| regulatory_closing_risk | Aerospace components, possible dual-use classification → voluntary/possibly mandatory AWV filing for Indian acquirer | 55 | .10 | .50 |

Available weight 0.88 → renormalized: `CP = 69.5 / 0.88 = 79`. Warning attached: "expect FDI-screening timeline if dual-use confirmed."

### 8.3 StandOutQuality — 76

| Pillar | Score | Drivers |
|---|---|---|
| Tech & IP (0.30) | 71 | 2 EP families + 1 utility model, one filed 2021 (62); one family cited 17× — cohort-high (75); ZIM grant 2022 + Horizon participation + €0.4 M capitalized development (78); 24 % of postings engineering roles (72) |
| Differentiation (0.30) | 77 | Branded product platform "FemtoDrive", trademarked, online configurator (80); trade press cites it as one of three European suppliers of sub-µm hollow-shaft actuators (82); DIN committee seat, 3 conference papers, TOP 100 award 2023 (74); EN 9100 + ISO 9001 (70) |
| Equity story (0.40) | 79 | Generated two-sentence pitch: *"Femtotec builds sub-micrometer precision servo-actuators that aerospace and semiconductor-equipment OEMs design into their machines. It is one of three European suppliers in this niche, exports 45 % of output, and protects its drive designs with EPO patents."* — specific and fact-backed (85); product-led with 45 % exports but machining capacity-bound (68); "differentiated engineering, frontier-adjacent" (75); resonance vs IN-public-2026 profile: precision components for semiconductors/aero/automation map to hot themes with richly-valued listed comparables (85) |

`SO = .30·71 + .30·77 + .40·79 = 76` — clears the stand-out screen (≥ 35) comfortably.

### 8.4 DataConfidence and DealScore

Per-dimension confidence (Σ original-weight × c, §6.3): `DC_AQ = 0.63`, `DC_CP = 0.60` (null ask hurts), `DC_SO = 0.67` →

```
DC            = .40·0.63 + .30·0.60 + .30·0.67 = 0.63
DealScore_raw = .40·72 + .30·79 + .30·76      = 75.3
DealScore     = 75.3 × (0.5 + 0.5·0.63)       = 75.3 × 0.815 = 61  →  Tier B (priority outreach)
```

No gates fired. The lead is genuinely strong (raw 75) but only moderately evidenced — exactly what Tier B means.

**What would move it:** FY2025 accounts landing (+fin confidence), corroborating the nexxt-change listing identity via a second source or broker contact (+CP confidence), and post-contact confirmation of customer concentration. DC ≈ 0.80 alone lifts the score to 68; combined with a confirmed ask ≤ 5× (CP → ~82), it reaches ~69 and approaches the Tier A line. Tier A is reserved for leads that are both excellent and corroborated — by design.

---

## 9. Funnel integration

### 9.1 Stages

| Stage | Trigger | Scoring used | Output |
|---|---|---|---|
| **0 Universe** | registry sweep (connectors) | none | raw companies in graph |
| **1 Screen** | new/updated company | **PreScore**: cheap class-A subset — region ∈ thesis, sector ∈ thesis, size band (headcount/equity as revenue proxy), owner age band, company age; plus gates G1/G2/G5 | pass → Enrich; fail → archived with reason |
| **2 Enrich** | PreScore pass, or D1 (DC < 0.35) from ranking | class-B collectors run: web, patents, jobs, listings, certifications | evidence-complete `NormalizedCompany` |
| **3 Rank** | enrichment complete or any input change | full framework: gates → dimensions → DC → DealScore → tier | ranked pipeline |
| **4 Outreach** | Tier A/B | sort: DealScore desc; tie-breaks: CP desc, then freshness of for-sale signal. For-sale signals have a 2-month confidence half-life — a fresh listing match should reach an operator within days | dossier + outreach task |
| **5 Monitor** | continuous | trigger-based re-scoring (below) | alerts, re-ranks |

Outreach compliance (from the M&A domain constraints): default channel is postal letter or phone to the company — cold email requires consent in Germany (§7 UWG), including B2B. Dossiers must never quote a person's registry birthdate or other personal data back at them; personal data is stored minimized (birth year, not full date).

### 9.2 Monitoring triggers

| Event (source) | Affected factors | Action |
|---|---|---|
| New annual accounts published (Bundesanzeiger) | all `aq.fin.*`, DC | re-score ≤ 24 h; alert if band entry/exit |
| GF/Prokura change (Handelsregister announcement) | `cp.no_successor_visible`, `aq.ops.*` | re-score; **alert** if younger same-surname GF appointed (succession solved → downgrade) or co-GF departs (signal up) |
| New marketplace listing match (nexxt-change/DUB) | `cp.for_sale_signals` | re-score immediately; push alert — contact-window clock starts |
| Insolvency notice (insolvenzbekanntmachungen.de) | Gate G1 | disqualify, notify if lead was Tier A/B |
| Patent filing/grant/lapse (EPO/DPMA) | `so.tech.*` | re-score weekly batch |
| Job-posting surge/collapse | `cp.stagnation`, `aq.ops.workforce_resilience`, `so.tech.engineering_talent` | re-score monthly batch |
| Trade-fair exhibitor lists update | `so.diff.niche_leadership` | re-score seasonally |
| Sanctions-list delta | Gate G2 | immediate re-check of all active leads |
| Auditor's report qualification in filing | `aq.legal.*` flag | warn + re-score |
| Capital increase / conversion (Umwandlung) announced | `aq.legal.structure_cleanliness`, `cp.*` | re-score; possible pre-sale restructuring signal — alert |

### 9.3 Calibration loop

Outreach outcomes (reply, meeting, LOI, close; loss reasons) are logged against the scores that drove them. Weights and anchors in this document are v1 priors — recalibrate once ≥ 50 outcome-labeled leads exist, version the framework on every recalibration, and keep rank-regression tests green (existing fixtures keep their relative order unless a reorder is deliberate and stated).

---

## Appendix A — Post-LOI checklist (class C: not in the automated score)

Data obtainable only with seller cooperation. Each item validates or corrects an automated factor; "typical surprise" is the empirically common direction of revision.

| # | Item | Validates / corrects | Typical surprise |
|---|---|---|---|
| 1 | Actual P&L detail + quality-of-earnings bridge (owner compensation, one-offs → true adjusted EBITDA/SDE) | `aq.fin.profit_level` | profit ↓ after normalizing under-market owner salary; occasionally ↑ (personal costs in P&L) |
| 2 | Customer list with top-10 revenue shares | `aq.fin.customer_concentration` | concentration higher than logo-count suggested |
| 3 | Contract inventory incl. **change-of-control clauses** (customers, suppliers, banks, leases) | new — no public proxy exists | CoC consents needed on key accounts |
| 4 | Pension obligations: actuarial valuation (HGB book value vs economic deficit) | `aq.fin.leverage_liabilities` | economic deficit > book provision |
| 5 | Related-party terms: owner-held real estate leased to company, shareholder loans, family payroll | `aq.fin.*`, `aq.legal.structure_cleanliness` | below/above-market rent distorting margins |
| 6 | Key-employee register, retention risk, non-competes | `aq.ops.management_depth`, `aq.ops.owner_dependency` | 1–2 unmarked key people |
| 7 | IP assignments: employee-inventor compliance (ArbnErfG), ownership of patents actually with the company (not the owner privately) | `so.tech.patent_portfolio` | patents held personally by owner |
| 8 | Open litigation and disputes docket | `aq.legal.litigation_press` | small disputes invisible in public data |
| 9 | Environmental phase-I on owned sites | `aq.legal.environmental` | legacy contamination on old industrial sites |
| 10 | Tax exposures: hidden profit distributions (vGA), VAT, transfer pricing if group | `aq.legal.*` | vGA findings in owner-managed companies |
| 11 | Order backlog and pipeline | `aq.fin.profit_trend`, `aq.dur.contract_visibility` | backlog quality varies widely |
| 12 | Realistic capex plan (deferred maintenance) | `aq.fin.capex_intensity` | catch-up capex after harvest mode |
| 13 | Seller price expectation, structure openness (Verkäuferdarlehen, earn-out), timeline | `cp.ask_realism`, `cp.channel` | expectation anchored above buy-box; seller-note openness is itself a positive willingness signal |
| 14 | Management retention willingness post-close | `cp.*`, `aq.ops.*` | owner wants faster exit than assumed |

LBO sanity check at LOI stage (from domain conventions): entry EV = multiple × adjusted EBITDA; EBITDA should cover debt service with ≥ ~1.3× headroom under the intended senior debt + seller note + equity structure.

## Appendix B — India-listing context (not scored)

Product decision 2026-07-07: the acquirer operates existing India listing infrastructure — legal team, listing process, and existing Indian companies/vehicles. Exchange-eligibility compliance (SEBI ICDR, NSE Emerge, BSE SME norms, cross-border holding structuring) is therefore **handled outside the platform** and is deliberately not an automated scoring dimension. No eligibility thresholds are encoded or claimed in this framework.

What the platform still contributes to the listing route, without scoring compliance:

1. **Story resonance for the exit market** — `so.story.market_resonance` scores narrative fit for Indian public-market investors via the pluggable `resonance_profile` config (§5.3). If the exit market ever changes, swap the profile; no model change needed.
2. **Cross-border friction surfacing** — `cp.regulatory_closing_risk` already flags German FDI-screening exposure for a non-EU acquirer; audit/reporting posture appears in Appendix A items 1 and 5, which feed the user's listing team after LOI.
3. **Evidence hand-off** — every scored lead carries its full provenance trail, which doubles as the starting dossier for the user's legal/listing workstream.

## Appendix C — Source landscape (DACH, per factor family)

Precedence rule everywhere: the issuing registry beats aggregators; a field without a source reference is omitted, never guessed (connector contract).

| Source | Yields | Feeds | Access | Refresh |
|---|---|---|---|---|
| Handelsregister (DE, per Amtsgericht) | legal identity (HRB/HRA + court), officers + birth years, Prokura, appointment dates, Gesellschafterliste documents, announcements | `cp.*` succession, `aq.ops.*`, `aq.legal.structure_cleanliness`, entity resolution | portal / structured retrieval | event-driven announcements |
| Bundesanzeiger / Unternehmensregister | annual accounts (depth per HGB size class), auditor's reports, notes incl. Anlagenspiegel, pensions, §248 capitalized development | all `aq.fin.*`, `so.tech.rnd_intensity` | portal / API | annual, 12–18 m lag |
| Firmenbuch (AT), Zefix + SHAB (CH) | AT/CH equivalents (CH publishes no birth years — expect lower CP confidence for Swiss targets) | as above per country | portal / API | event-driven |
| EU BRIS | cross-border registry interconnection (field depth varies) | entity resolution, EU expansion | API | varies |
| insolvenzbekanntmachungen.de | insolvency notices | Gate G1, `aq.legal.insolvency_compliance` | portal | daily |
| EU / OFAC sanctions lists | sanctions/embargo screening | Gate G2 | download | on publication |
| Transparenzregister | beneficial-owner consistency | `aq.legal.insolvency_compliance` | restricted portal | on change |
| EPO OPS / Espacenet, DPMA register | patent families, legal status, citations, inventors | `so.tech.*`, `aq.ops.owner_dependency` (inventor concentration) | API | weekly |
| EUIPO / DPMA trademarks | brands, product-name registrations | `so.diff.product_uniqueness` | API | monthly |
| Förderkatalog (foerderportal.bund.de), CORDIS | public R&D grants, Horizon participation | `so.tech.rnd_intensity` | portal / API | quarterly |
| nexxt-change.org, DUB.de, broker sites | anonymized succession/sale listings | `cp.for_sale_signals` | portal | **daily** (contact-window critical) |
| Thru.de / EU PRTR, BImSchG + Altlasten registers (per Land) | emissions, permits, site-risk hints | `aq.legal.environmental` | portal | annual |
| TED (EU tenders) | awarded public contracts + durations | `aq.dur.contract_visibility` | API | weekly |
| Trade-fair exhibitor directories (Hannover Messe, SPS, …) | niche presence, product categories | `so.diff.niche_leadership` | portal | seasonal |
| DAkkS + certifier registers | accredited labs, certification corroboration | `so.diff.certification_depth`, `aq.dur.switching_costs` | portal | quarterly |
| Standards bodies (DIN/VDE committee rosters) | technical-authority membership | `so.diff.technical_authority` | portal | yearly |
| Job portals (StepStone, Indeed, LinkedIn) + careers pages | posting mix, ERP/tooling mentions, hiring trend | `so.tech.engineering_talent`, `aq.ops.*`, `cp.stagnation` | scrape within ToS / APIs | monthly |
| Kununu | employer-review volume/trend | `aq.ops.workforce_resilience` | portal | monthly |
| BA Engpassanalyse | shortage-occupation list | `aq.ops.workforce_resilience` | download | yearly |
| Destatis / Eurostat / VDMA / ZVEI | sector cohorts: margins, growth, revenue-per-employee | `aq.fin.margin_vs_peers`, `aq.mkt.*`, estimation ladder rung 3 | download | yearly |
| Company websites + Wayback Machine | products, references, exports (languages, offices), history | `aq.fin.revenue_quality`, `aq.fin.customer_concentration`, `so.diff.*`, `so.story.*` | crawl (robots-respecting) | monthly |
| Trade & local press, IHK publications | leadership claims corroboration, succession mentions, adverse news | `so.diff.niche_leadership`, `cp.for_sale_signals`, `aq.legal.litigation_press` | search/API | weekly |
| Curated sector-resonance table (internal config) | exit-market theme heat + comparables existence | `so.story.market_resonance` | maintained in repo config | quarterly review |

GDPR note applying to all officer data: public-register personal data is processed under legitimate interest (Art. 6(1)(f)), stored minimized (birth year / age bracket), never enriched from unofficial scraped people-data sources.
