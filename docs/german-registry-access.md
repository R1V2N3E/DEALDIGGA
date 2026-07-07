# German Registry Access — Decision Memo (P3-02)

| | |
|---|---|
| Status | Decision memo — research complete, no code |
| Date | 2026-07-07 (all sources retrieved this date unless noted) |
| Author | P3-02 research agent |
| Feeds | P3-02b (implementation), evaluation-framework Appendix C (DE sources), add-data-connector skill step 1 |
| Binding rules applied | security charter §5 (politeness/ToS/SSRF), add-data-connector skill (ToS-forbidden ⇒ not connected), ma-domain (GDPR minimization) |

---

## 1. Executive decision

**Recommended v1 path: a free `de-handelsregister` connector against the official
common register portal (handelsregister.de), operating strictly inside the
portal's 60-requests/hour usage cap and retrieving the free structured
XJustiz XML ("SI — Strukturierter Registerinhalt") per company.** This covers
legal identity, register number + court, legal form, capital, status, officers
(Geschäftsführer/Prokura) **including birth dates** (truncated to year at
normalization), and register history — i.e. the entity-resolution key and the
`cp.*` succession factors plus `aq.ops.*`/`aq.legal.structure_cleanliness`
inputs the framework needs most.

**Financial statements are the one data class with no polite free automation
path.** Published accounts are free to *view* on unternehmensregister.de, but
that portal's robots.txt disallows its search/register-information paths and
its terms are built around manual use; the Bundesanzeiger's terms expressly
forbid systematic collection. Per our own charter (§5.5: a source that forbids
automated access is not connected) the free path for German financials is
limited to the estimation ladder (framework §3.1.1 rung 2–3) — unless the user
approves the cheapest legitimate structured source, **OpenRegister at
€59/month** (§6 below). The recommendation is to ship the free registry
connector first (P3-02b) and put the €59/month financials decision to the user
(P3-02c).

Rejected as v1 paths: Offene Register (data frozen at 2019 — fails freshness),
OpenCorporates (free tier excludes commercial use; paid ≈ €220/month with no
financials), Transparenzregister (legally closed to us since the ECJ ruling),
scraping handelsregister.de beyond the cap (portal FAQ warns of §§303a/b StGB
criminal exposure), NorthData/Zephira/Dealfront (€500+/month — noted as the
paid upgrade path, not v1).

Why this is defensible under the "no scraping against ToS" rule: the portal's
Nutzungsordnung caps *frequency* ("no more than 60 searches or entity
retrievals per hour") rather than banning automation outright, §9(1) HGB
grants everyone inspection for information purposes, and the portal itself
offers a whitelist-IP registration at the Servicestelle (AG Hagen) for users
with a justified need above the cap — i.e. sub-cap automated retrieval with an
identifying User-Agent is contemplated by the operator. We stay well under the
cap, and optionally file the (free) whitelist application to remove all doubt
(§5.3).

## 2. Comparison of access paths

Effort = implementation effort against the existing Connector interface.
"Officers+DOB" = officers with birth dates/years, the `cp.owner_age` input.

| Path | Coverage | Legality / ToS | Cost | Effort | Freshness |
|---|---|---|---|---|---|
| **handelsregister.de portal, SI XML** (recommended) | Identity, HRA/HRB + court, legal form, capital, status, officers+DOB, Prokura, register history (CD), Gesellschafterliste as PDF (DK); **no** financials, headcount, industry code | Nutzungsordnung: ≤60 searches/retrievals per hour; portal FAQ warns mass queries may be criminal (§§303a/b StGB); document retrieval free since 2022-08-01; whitelist-IP available on application; no robots.txt (404, checked 2026-07-07) | Free | M–L: JSF/ViewState session flow + XJustiz XML parsing (public schemas); proven by community clients (bundesAPI, yeahoffline); portal fragility real (homepage currently warns of search problems) | Register events visible immediately on first retrievability (§10 HGB post-DiRUG); announcements page holds 8 weeks |
| **Unternehmensregister (unternehmensregister.de)** | Same register info via proxy, plus published annual accounts (FYs starting ≥2022), insolvency notices, capital-market info; micro-company "hinterlegte" balance sheets €1.00+VAT each (registration required) | Search/viewing free; **robots.txt disallows /de/suche, /de/registerinformationen, /de/veroeffentlichung** (checked 2026-07-07); ToS built around manual use + fee flow for deposited accounts; no public retrieval API (their "Schnittstellen" are for *filing*, not fetching) | Free to view; €1/doc micro accounts | Automation contrary to robots ⇒ **not connectable** per charter §5.5; manual/operator use fine | Accounts: statutory 12–18 m lag (structural) |
| **Bundesanzeiger / publikations-plattform** | Accounts for FYs starting before 2022 (successor for newer FYs is the Unternehmensregister per DiRUG); other gazette publications | AGB forbid storing to a retrieval system, systematic collections, commercial re-use of the info services (Bundesanzeiger Verlag AGB §7.2; D052 "Info-Dienst" AGB §6a) | Free to view | **Not connectable** (explicit ToS ban) | Historical FYs only — declining relevance |
| **Offene Register (offeneregister.de, OKFN/OpenCorporates)** | 5.1 M companies + officers, bulk SQLite/JSONL, CC-BY 4.0 | Clean license (CC-BY 4.0, attribution OpenCorporates) | Free | S (bulk import) | **Frozen: scraped 2017-06→2019-01** (data README); files dated 2019-02 / one 2022-10; OpenSanctions marks it "current until 2019-02-01". Fails freshness for live scoring; usable only as historical cross-check (e.g. officer-tenure lower bounds) |
| **OpenCorporates API** | DE identity + officers from gazette pipeline; no financials, no enrichment | Free tier = journalists/NGOs/academics only ("Permitted Users") — commercial use excluded; commercial API from £2,250/year (≈€220/mo), 500 calls/month cap | £2,250/yr+ | S (clean REST) | DE "last updated 2026-07-01"; incorporations daily, updates weekly |
| **GLEIF (already ingested)** | 390,092 active German LEIs (golden copy 2026-06-19) vs >4 M registered companies — <10 %, skewed to funds/financial entities/large corporates; near-zero owner-managed SME coverage | Open (CC0) — already live | Free | Done | Daily |
| **Transparenzregister (UBOs)** | Beneficial owners, share percentages | **Closed**: since ECJ 2022-11-22 (C-37/20, C-601/20) public access requires per-entity "berechtigtes Interesse"; API only for AML-obliged entities; no programmatic path for us | n/a | n/a | n/a — UBO proxy stays the Gesellschafterliste (free DK PDF, usually scanned) |
| **Destatis URS / Unternehmensbasisdatenregister** | Statistical business register / federal basis register (Wirtschaftsnummer) | Authority-facing only (UBRegG: serves "angebundene Register"); unit-level data not public | n/a | n/a | n/a |
| **OpenRegister (openregister.de)** — cheapest paid | 4 M+ companies from official sources: identity, officers, **financials (Bundesanzeiger/UReg-derived)**, documents, ownership; realtime register pull option | Commercial API, credit-based; positions itself as sourcing from official registers | **Free 50 req/mo; Pro €59/mo = 5,000 credits** (company details 10 cr, financials 10 cr, realtime +10 cr); Business €249/mo | S (REST + SDKs) | Realtime option fetches live from Handelsregister; base data continuously synced |
| **handelsregister.ai** — paid alternative | Similar: search 1 cr, org fetch 5–21 cr (incl. financial KPIs, balance-sheet accounts, P&L), documents 15 cr | Commercial API | €69/mo = 8,000 credits | S | Realtime mode +10 cr |
| **NorthData** — paid, deep | DE identity, officers, deep financials, industry code, ownership; CSV bulk | Commercial API | €500/mo (M, 5,000 pulls incl.) … €1,000/mo (XL deep financials); bulk €2,250/quarter/country | S | Continuous |
| **Zephira / Firmium / Dealfront** | Normalized DE(+DACH) registry + financials, enterprise SLAs | Commercial | Custom/enterprise pricing | S | Continuous |

## 3. Recommended implementation plan (P3-02b, connector-skill-shaped)

Source id `de-handelsregister` (already the skill's example), one directory
under `src/connectors/de-handelsregister/`, behind the shared Connector
interface. Steps map to the add-data-connector checklist:

1. **Research header** (skill step 1): record in the module header — access
   path = common register portal, Nutzungsordnung cap 60 searches/entity
   retrievals per hour, free retrieval since 2022-08-01, §9(1) HGB information
   purpose, whitelist-IP option at Servicestelle Registerportal (AG Hagen),
   this memo as the ToS review.
2. **Entities/fields obtainable** (search flow → hit list → SI XML per
   company; XJustiz register module, XML — schemas public on xjustiz.de):
   - Identity: legal name, legal form, seat, business address, share capital,
     register number + register type (HRA/HRB) + Amtsgericht — the exact
     entity-resolution priority-1 key from the skill.
   - Officers: Geschäftsführer/Vorstand/persönlich haftende Gesellschafter and
     Prokuristen with name and birth date (XJustiz `Type.GDS.Geburt`) —
     truncate to `birthYear` at normalization (GDPR minimization, charter
     §7.3.2). Feeds `cp.owner_age`, `cp.no_successor_visible`,
     `aq.ops.owner_dependency`, `aq.ops.management_depth`.
   - History: chronological content (CD-equivalent data in SI) — appointment
     dates for `cp.tenure_founder`; status (active / liquidation / deleted)
     and Umwandlung events for gates and alerts.
   - Documents (DK, free): Gesellschafterliste PDFs — often scanned images;
     do NOT parse in v1, store the deep link as provenance ref for the
     operator (feeds `aq.legal.structure_cleanliness` manually).
   - Announcements: the portal's Bekanntmachungen listing (8-week window) as
     the watchtower change-detection feed (GF changes, liquidations,
     Umwandlungen) within the same request budget.
3. **Polite-access parameters** (charter §5.5 / F6): host allowlist
   `www.handelsregister.de`; `HOST_MIN_INTERVAL_MS` override ≈ 65–75 s
   (≈ 50/h sustained, comfortably under the documented 60/h cap — comment the
   cap in the override map); shared budget across search + SI + announcement
   requests; per-scan cap ≈ 8 companies (matches the enrichment-queue batch);
   long TTL cache (SI re-fetch only on announcement hit or ≥30 d age);
   identifying User-Agent; ≤3 retries then typed error; **stop-and-flag on
   any captcha or block page — never work around it**.
4. **Provenance** per field: `sourceId: "de-handelsregister"`, ref =
   `"<HRB|HRA> <nr>, Amtsgericht <court> — SI"` plus the portal deep link,
   `fetchedAt`, method `structured_parse` (XML) — matching the framework §7.5
   example verbatim and the DC base 0.95 (issuing registry).
5. **Entity resolution**: register number + court exact first; then normalized
   name + address; fuzzy = review-flagged only. Never overwrite
   register-sourced fields with aggregator data (existing merge rule).
6. **Errors**: portal down / session expiry / captcha ⇒ typed error, empty
   sets, no fabrication. The portal currently displays a notice about search
   problems — build for flakiness.
7. **Testing**: synthetic XJustiz fixtures under `tests/` (parse, normalize,
   provenance completeness); one manual live probe of 1–3 well-known
   companies at ≤1 request/minute before declaring done; no live calls in
   automated tests.
8. **Register + document**: add to `CONNECTORS`, `SourceId` union (additive),
   `.env.example` (no credentials needed for v1; whitelist-IP is
   infrastructure, not a secret).
9. **Optional derisking, recommended**: file the free whitelist-IP
   application with the Servicestelle Registerportal (AG Hagen) stating
   purpose (internal M&A research, ~≤1,000 retrievals/day ceiling) — removes
   any ambiguity and lifts the cap if ever needed. Requires a static IP; a
   user action, not code.

### What CANNOT be obtained free — and the scoring factors left uncovered

| Missing data class | Why | Framework factors affected for DE companies |
|---|---|---|
| Financial statements (automated) | UReg robots/ToS, Bundesanzeiger ToS (§2 table) | all `aq.fin.*` stay on estimation ladder rung 3 or notYetCollected; `so.tech.rnd_intensity` loses the §248/Anlagenspiegel input; DC stays low ⇒ most DE targets route to Enrich (D1), not ranked — same honest behavior as today's GLEIF-only stubs |
| Revenue / headcount / industry code | Not in the register at all (register carries no headcount, revenue, or industry code) | `aq.fin.profit_level` rung 3 needs headcount from webscan/job ads; NACE for cohort factors (`aq.mkt.fragmentation`, `margin_vs_peers`) must be classified from the register's Gegenstand text (LLM classification, ×0.70 modifier, class B) |
| UBOs beyond Gesellschafterliste | Transparenzregister closed (ECJ) | `aq.legal.insolvency_compliance` transparency cross-check degrades to Gesellschafterliste-PDF manual review |
| Gesellschafterliste as structured data | Scanned PDFs | `aq.legal.structure_cleanliness` = manual/deferred (deep link stored) |

Free complement already compatible: insolvenzbekanntmachungen.de for Gate G1
(framework Appendix C) — separate item, not part of P3-02b.

## 4. Legal cautions

- **Do not exceed the 60/h portal cap, ever.** The Nutzungsordnung makes >60
  searches/entity retrievals per hour impermissible, and the portal FAQ states
  mass automated queries frequently reach levels constituting criminal
  offences under §§303a/303b StGB (data alteration / computer sabotage).
  Budget enforcement lives in code, not convention.
- **Do not scrape Bundesanzeiger or automate unternehmensregister.de search
  paths** (ToS ban / robots disallow, §2). German case law (BGH I ZR 224/12,
  2014-04-30; OLG Frankfurt 6 U 221/08) treats ToS-only scraping bans as weak
  absent technical barriers — but our charter binds us to ToS compliance
  regardless, so this is academic.
- **GDPR (officer data)**: registry officer data is processed under Art.
  6(1)(f) legitimate interest with provenance retained; birth dates truncate
  to year at normalization; no people-enrichment from unofficial sources; no
  officer personal data in outreach text (ma-domain + charter §7.3). The
  Transparenzregister restriction (ECJ C-37/20/C-601/20) is a hard legal
  boundary — do not attempt indirect UBO reconstruction from restricted
  sources; Gesellschafterliste filings are the lawful public proxy.
- **Re-use posture**: the EU High-Value-Datasets Implementing Regulation
  (EU) 2023/138 lists company registers among datasets Member States must
  provide free via API + bulk under CC-BY/CC0-equivalent terms, applicable
  since 2024-06-09; Germany has not implemented this for the Handelsregister
  as of 2026-07 (no official API or bulk exists). Track this — an official
  API would obsolete the portal connector's fetch layer (parse/normalize
  survive). Re-check ~quarterly via GovData/BMJ announcements.

## 5. Decision needed from user — German financials (paid)

Automated, structured German financial statements (balance sheets; P&L for
medium+ companies per HGB §267/§326) are **only** available to us through a
commercial provider — the free portals cannot be politely automated (§2, §4).

- **Option A (recommended if aq.fin coverage for DE matters in v1):
  OpenRegister Pro, €59/month + VAT** — 5,000 credits/month ≈ 500 financials
  pulls (10 credits each) — far above our queue throughput. Free tier (50
  req/month, no card) allows a zero-cost evaluation first. Aggregator
  provenance (DC base 0.75, "curated aggregator — only when registry lacks
  the field"), each datum carrying the provider ref + underlying filing
  reference.
- Option B: handelsregister.ai, €69/month (8,000 credits; org fetch with
  financial features 5–21 credits) — comparable, slightly pricier.
- Option C: NorthData XL, €1,000/month — deep multi-year financials +
  industry codes; the "serious money" upgrade, not v1.
- Option D: no spend — German companies score on registry + webscan + patent
  signals only; `aq.fin.*` largely uncovered; most DE targets sit in the
  Enrich queue below the DC 0.35 ranking bar. Honest, but blunts the priority
  region.

The registry connector (P3-02b) is valuable under every option and starts now;
the financials add-on (P3-02c) is blocked only on this choice.

## 6. Sources (all retrieved 2026-07-07)

1. Registerportal Nutzungsordnung, Ziffer 5/7 (60 searches-or-retrievals/hour
   cap; whitelist-IP at Servicestelle AG Hagen) — text as republished with
   source reference by github.com/amacado/handelsregister-cli (quoting
   handelsregister.de terms, their retrieval 2024-10-04) and
   github.com/bundesAPI/handelsregister (quoting the portal Nutzungsordnung
   and FAQ incl. the §§303a/b StGB warning). Portal's own information page
   returned 404 to direct fetch this date; homepage (fetched 2026-07-07)
   confirms operation by Ministerium der Justiz NRW, portal v2.12.9
   (2026-04-21), current search-problems notice.
2. BMJV, "Handelsregister" topic page — free retrieval of register documents
   since 2022-08-01.
3. unternehmensregister.de "Kosten" — search/AD/CD/HD/DK/UT/SI free since
   2022-08-01; hinterlegte Jahresabschlussunterlagen €1.00+VAT, registration
   required.
4. unternehmensregister.de "Registerinformationen" + fimportal.de service
   description — SI = XML for automated further processing (XJustiz), formats
   per document type.
5. unternehmensregister.de/robots.txt (fetched 2026-07-07) — Disallow on
   /de/suche, /de/registerinformationen, /de/veroeffentlichung etc.
6. Unternehmensregister Allgemeine Nutzungsbedingungen (D061, PDF) — §3
   Einsichtnahme/Abrufe, §4 registration for fee-based deposited accounts;
   DiRUG filing-channel change (FYs starting after 2021-12-31 filed to UReg).
7. publikations-plattform.de "Schnittstellen" — mass interfaces exist for
   *filing* (XML/XBRL submission), not retrieval.
8. Bundesanzeiger Verlag AGB §7.2/7.3 and Bundesanzeiger Info-Dienst AGB
   (D052) §6 — prohibition of local retrieval systems, systematic
   collections, commercial re-use; database-right reservation.
9. IHK Frankfurt "Änderungen bei Handelsregisterbekanntmachungen" + §10 HGB
   (dejure) — since DiRUG (2022-08-01) entries are announced via first online
   retrievability; separate announcement portal discontinued; portal
   announcements page holds 8 weeks.
10. XJustiz spec 3.6.2 (xjustiz.justiz.de, PDF) — `Type.GDS.Geburt` /
    `geburtsdatum` structured fields; XJustiz is the free public XÖV standard.
11. Commission Implementing Regulation (EU) 2023/138 (EUR-Lex) + GovData HVD
    FAQ + data.europa.eu HVD best-practices report — company registers =
    high-value datasets; API + bulk + CC-BY/CC0 required; applicable
    2024-06-09; Germany's reporting due 2025-02-09; heise (2024) on the
    related DGA infringement procedure against Germany.
12. Zephira.ai "Germany Handelsregister — Complete Guide 2026" — no official
    API as of 2026; 60/h as the central constraint; register lag
    weeks–months; Gesellschafterliste = scanned PDFs; no headcount/revenue/
    industry code in the register; Transparenzregister access matrix.
    (Vendor content — used for current-state corroboration, not as authority.)
13. offeneregister.de + data README + daten.offeneregister.de index +
    OpenSanctions dataset page — scrape window 2017-06→2019-01, CC-BY 4.0
    (attribution OpenCorporates), files dated 2019-02-05 (one
    `handelsregister.db` 2022-10-21), "current until 2019-02-01".
14. OpenCorporates: knowledge-base DE page (data last updated 2026-07-01;
    incorporations daily / updates weekly), pricing page (API from
    £2,250/year, 500 calls/month), Terms of Use (free at-scale access only
    for journalists/NGOs/academics; commercial excluded).
15. GLEIF golden-copy statistics via lei-registry.com (2026-06-19): 390,092
    active German LEIs; GLEIF Q1-2026 report: >3 M active LEIs global.
16. Transparenzregister: ECJ 2022-11-22, C-37/20 & C-601/20 (Noerr, FGS, GvW
    analyses); transparenzregister.de guidance PDFs — public access requires
    demonstrated berechtigtes Interesse per entity.
17. OpenRegister: openregister.de/api + docs.openregister.de/pricing — Free
    50 req/mo; Pro €59/mo 5,000 credits; Business €249/mo; company details
    10 cr (realtime +10), financials 10 cr; sources = Handelsregister,
    Bundesanzeiger, web.
18. handelsregister.ai FAQ + documentation — €69/mo 8,000 credits;
    fetch-organization 5–21 cr incl. financial KPIs/balance-sheet/P&L
    features; documents 15 cr; 60/min rate limit.
19. NorthData Data Service (northdata.de/_data, /_csvexport) — Data API M
    €500/mo … XXL €1,500/mo, 5,000 pulls included; CSV exports from
    €2,250/quarter/country; DE in all tiers.
20. Firmium (firmium.de) — DACH registry API, custom pricing, daily DE sync
    (hourly AT); test account. (Alternative paid gateway, not priced
    publicly.)
21. Unternehmensbasisdatenregistergesetz (UBRegG) draft/BMWK PDF — basis
    register is authority-facing (Wirtschaftsnummer; serves connected
    registers), not a public data source.
