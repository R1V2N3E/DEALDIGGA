---
name: ma-domain
description: >-
  Condensed M&A and DACH-registry domain knowledge for DealDigga — EBITDA vs
  SDE, valuation multiples, LBO sanity math, succession signals, German
  registry structure (Handelsregister, Bundesanzeiger, HGB size classes), and
  GDPR/UWG constraints on personal data and outreach. Use when implementing or
  reviewing scoring signals, valuation features, dossiers, outreach drafts,
  buy-box parameters, or when interpreting German or EU registry data.
---

# M&A Domain Knowledge

Reference for building DealDigga features. The numbers below are screening heuristics for pipeline ranking — always label outputs as estimates, never as valuations or legal advice.

## Earnings metrics

- EBITDA: earnings before interest, taxes, depreciation, amortization. Standard for companies with professional management.
- SDE (seller's discretionary earnings): EBITDA plus one full owner compensation package (salary, benefits, personal expenses run through the business). Standard for owner-operated small businesses. Rule of thumb: SDE below ~€500k–1M earnings, EBITDA above.
- Adjusted EBITDA: normalize one-time items and above/below-market owner salary before applying multiples.

## Valuation multiples (screening heuristics)

- Owner-operated small business: ~2–4x SDE.
- Lower middle market: ~4–8x EBITDA. Multiples rise with size, recurring revenue, growth, and management depth.
- Sector matters: recurring-revenue software/services trade high; project-based construction/trades trade low.
- Enterprise value = multiple × earnings; equity value = EV − net debt.

## LBO sanity math

Entry EV = multiple × adjusted EBITDA. DACH succession deals are typically financed with senior bank debt, a seller note (Verkäuferdarlehen), and equity. Quick viability check: EBITDA should cover debt service (interest + amortization) with headroom, roughly ≥1.3x coverage. Willingness to seller-finance is itself a succession signal.

## Succession signals (likelihood-to-sell inputs)

- Owner or managing director age ≥ ~55–60. Germany's Nachfolgewelle: hundreds of thousands of SMEs face succession in the coming years.
- Long owner tenure (20+ years), founder-managed.
- Owner is both Gesellschafter (shareholder) and sole Geschäftsführer (managing director), no younger family member among officers.
- Stagnant headcount or revenue across recent filings.
- Recent departure of a co-managing director without replacement.

## German/EU registry landscape

- Handelsregister: the commercial register, kept per local court (Amtsgericht). Register numbers: HRB = corporations (GmbH, AG, UG), HRA = partnerships and sole traders (e.K., OHG, KG). Company identity key = register number + court.
- Bundesanzeiger / Unternehmensregister: financial statement publication under §325 HGB. Filings lag 12–18 months; treat data as stale by design and surface report dates.
- HGB §267 size classes drive disclosure depth: micro and small companies file condensed balance sheets, usually no P&L — revenue is often unavailable and must be estimated (mark low confidence; provenance = the estimate's inputs).
- EU: BRIS interconnects national business registers; coverage and field depth vary widely by country.
- Terms agents will hit: Jahresabschluss (annual accounts), Bilanz (balance sheet), GuV (P&L), Prokura (signing authority), Gesellschafterliste (shareholder list), Nachfolge (succession).

## GDPR and outreach constraints

- Officer names and birthdates from registries are public but remain personal data: process under legitimate interest (Art. 6(1)(f) GDPR), keep provenance, and minimize — store birth year or age bracket instead of full birthdate where sufficient.
- Do not enrich people-data from unofficial scraped sources.
- Outreach: in Germany, cold marketing email requires consent (§7 UWG), including B2B. Default outreach drafts to postal letter or phone to the company; never default to cold email.
- Never generate outreach that quotes a person's birthdate or other personal detail back at them; reference the company, not the person's data.

## Verify against repo

Nothing here depends on repo structure. Where these concepts get encoded (buy-box fields, scoring signal registry, dossier templates), check `src/lib/types.ts`, `src/scoring/`, and `src/ai/` for the current shapes.
