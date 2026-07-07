import type { WebFact, WebFactKey } from "@/lib/types";

/**
 * Deterministic website-signal extraction (P1-05). Pure functions over
 * fetched page text — no network, no LLM. Every extracted fact carries its
 * grounding evidence: the page URL and the text snippet the keyword matched
 * in (ai-quality-charter: no fact without stored evidence; the deterministic
 * path works with no LLM key by construction).
 *
 * Keyword tables cover the connected markets' languages: EN, NO, DK/SE, FR,
 * DE. Extraction is deliberately conservative (framework P4): self-published
 * claims are recorded as claims, never upgraded to corroborated facts.
 *
 * Value shapes per key (stored in web_signals.value):
 * - crawl: JSON {pagesFetched: number, homepageOk: boolean}
 * - revenue_model: "aftermarket" | "mixed" | "project_services"
 * - product_offering: "branded_products" | "products_and_services" | "services_only"
 * - qualification_barriers: "qualified_into_customers" | "none_found"
 * - installed_base: "claimed_base" | "aftermarket_presence" | "none_found"
 * - contract_visibility: "multi_year_evidence" | "partnerships_claimed" | "none_found"
 * - certifications: JSON {names: string[], highBarrier: string[]} (claims as printed, uncorroborated)
 * - rnd_signals: JSON string[] ⊆ ["rnd_function","research_collaboration","public_grants"]
 * - authority_signals: JSON string[] ⊆ ["awards","standards_committee","publications"]
 * - leadership_claims: JSON string[] (verbatim claim snippets, uncorroborated)
 * - hiring: "apprenticeship_and_hiring" | "hiring_active" | "none_found"
 * - engineering_roles: JSON {engineering: number, total: number}
 * - digital_channel: "shop_or_configurator" | "none_found"
 * - export_orientation: JSON {languages: number, exportSignals: string[]}
 * - founding_year_claim: "1948"
 * - officers_corroborated: JSON string[] (registry officer names seen on site)
 */

export interface PageText {
  url: string;
  /** Plain text (post htmlToText). */
  text: string;
}

export interface ExtractContext {
  /** Registry officer names for the cross-check (no new personal data is collected). */
  officerNames?: string[];
  /** Language-alternate count detected on the homepage HTML (hreflang etc.). */
  languageCount?: number;
}

// ------------------------------------------------------------ html helpers

/** Strip HTML to searchable plain text. Deterministic, dependency-free. */
export function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&auml;/gi, "ä")
    .replace(/&ouml;/gi, "ö")
    .replace(/&uuml;/gi, "ü")
    .replace(/&aelig;/gi, "æ")
    .replace(/&oslash;/gi, "ø")
    .replace(/&aring;/gi, "å")
    .replace(/&eacute;/gi, "é")
    .replace(/&egrave;/gi, "è")
    .replace(/&#(\d+);/g, (_, d: string) => {
      const code = Number(d);
      return code > 31 && code < 65536 ? String.fromCharCode(code) : " ";
    })
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120_000);
}

/**
 * Count language alternates on a homepage: hreflang links plus common
 * language-switcher path hints. Lower bound; 1 = single-language site.
 */
export function detectLanguageCount(html: string): number {
  const hreflangs = new Set(
    [...html.matchAll(/hreflang=["']?([a-zA-Z-]{2,7})["']?/gi)]
      .map((m) => m[1].toLowerCase().split("-")[0])
      .filter((l) => l !== "x"),
  );
  if (hreflangs.size >= 2) return hreflangs.size;
  const pathLangs = new Set(
    [...html.matchAll(/href=["'][^"']*\/(en|de|fr|no|nb|da|sv|es|it|nl|pl)(?:\/|["'])/gi)].map((m) =>
      m[1].toLowerCase(),
    ),
  );
  return Math.max(hreflangs.size, pathLangs.size >= 2 ? pathLangs.size : 1, 1);
}

// ------------------------------------------------------------ matching core

interface Hit {
  url: string;
  snippet: string;
  match: string;
}

function snippetAround(text: string, index: number, matchLen: number): string {
  const start = Math.max(0, index - 90);
  const end = Math.min(text.length, index + matchLen + 90);
  return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
}

/** Find the first match of any pattern per page; return one hit per page. */
function findHits(pages: PageText[], patterns: RegExp[], maxHits = 3): Hit[] {
  const hits: Hit[] = [];
  for (const page of pages) {
    for (const pattern of patterns) {
      const re = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : pattern.flags + "g");
      const m = re.exec(page.text);
      if (m) {
        hits.push({ url: page.url, snippet: snippetAround(page.text, m.index, m[0].length), match: m[0] });
        break; // one evidence snippet per page is enough
      }
    }
    if (hits.length >= maxHits) break;
  }
  return hits;
}

const evidence = (hits: Hit[]) => hits.map((h) => ({ url: h.url, snippet: h.snippet }));

// ------------------------------------------------------------ keyword tables

// Recurring-revenue commitments (aq.fin.revenue_quality — fact web.revenue_model).
// Deliberately excludes spare-parts terms, which belong to installed_base (§2.6).
const SERVICE_CONTRACT = [
  /service\s?(avtale|avtaler|kontrakt|aftale|agreement|contract)/i,
  /vedlikeholds(avtale|kontrakt)/i,
  /maintenance (contract|agreement|plan)/i,
  /contrat[s]? (de maintenance|d'entretien|de service)/i,
  /wartungsvertr(ag|äge)/i,
  /serviceavtal/i,
  /abonnement/i,
];
const RENTAL = [/\butleie\b/i, /\brental\b/i, /location de (machines|matériel)/i, /vermietung/i, /\budlejning\b/i];

// Installed base / aftermarket demand (aq.dur.installed_base — fact web.installed_base).
const SPARES = [
  /reservedel(er|s)?/i,
  /spare\s?parts/i,
  /pièces (détachées|de rechange)/i,
  /ersatzteil/i,
  /reservedele/i,
  /slitedeler/i,
  /wear parts/i,
];
const FIELD_BASE_CLAIM = [
  /(over|more than|mer enn|flere enn|plus de|über|mehr als)\s+[\d.,\s]+\s*(units|anlegg|installasjoner|installations|maskiner|machines|anlagen|systemer|systems)\b/i,
  /[\d.,]+\s*(anlegg|installasjoner|installations|units|anlagen)\s+(i drift|in operation|en service|im einsatz|installert|installed)/i,
];
const SERVICE_NETWORK = [/service\s?(nettverk|network|apparat|team|avdeling|department)/i, /døgnvakt/i, /24\/7 service/i, /service after sales|after-?sales/i];

// Qualification barriers (aq.dur.switching_costs — fact web.switching_costs).
const QUALIFICATION = [
  /design[- ]in\b/i,
  /(approved|qualified|godkjent|godkendt|agréé|homologué|zugelassen|qualifiziert)\s+(supplier|vendor|leverandør|leverandor|partner|fournisseur|lieferant)/i,
  /leverandørgodkjenn/i,
  /(customer|kunde|client)[- ]?(audit|audits|audited|revisjon)/i,
  /qualifisert (hos|for|til)/i,
  /spesifisert inn/i,
  /specified into/i,
  /first article inspection|ppap\b/i,
];

// Contract visibility (aq.dur.contract_visibility — fact web.contract_visibility).
const MULTI_YEAR_CONTRACT = [
  /rammeavtale/i,
  /rammeaftale/i,
  /framework (agreement|contract)/i,
  /contrat[- ]cadre/i,
  /rahmenvertr(ag|äge)/i,
  /(flerårig|langsiktig|multi-?year|long-?term|langfristig|pluriannuel)[a-zé]*\s+(avtale|kontrakt|contract|agreement|vertrag|contrat|samarbeid)/i,
  /(awarded|tildelt|vunnet|won)\s+(a\s+)?(contract|kontrakt|anbud|tender|marché)/i,
];
const PARTNERSHIP = [
  /(offisiell|official|authorized|autorisert|autoris[eé]|offizieller?)\s+(partner|forhandler|dealer|distribut)/i,
  /oem[- ](partner|supplier|leverandør)/i,
  /(eksklusiv|exclusive|exclusif)\s+(forhandler|distributor|partner|distributeur)/i,
  /distributør for/i,
  /importør (av|for)/i,
];

// Certifications (so.diff.certification_depth — fact certs.high_barrier).
// Claims only — corroboration needs certifier registers, so scoring treats
// these per the framework red-flag rule (claimed-uncorroborated → floor + warn).
const CERT_PATTERNS: { name: string; re: RegExp; highBarrier: boolean }[] = [
  { name: "EN/AS 9100", re: /\b(EN|AS)[\s-]?9100\b/i, highBarrier: true },
  { name: "ISO 13485", re: /\bISO[\s-]?13485\b/i, highBarrier: true },
  { name: "IATF 16949", re: /\bIATF[\s-]?16949\b/i, highBarrier: true },
  { name: "Nadcap", re: /\bnadcap\b/i, highBarrier: true },
  { name: "ATEX", re: /\bATEX\b/, highBarrier: true },
  { name: "IRIS / ISO 22163", re: /\bISO[\s-]?22163\b|\bIRIS[\s-]certif/i, highBarrier: true },
  { name: "EN 1090", re: /\bEN[\s-]?1090\b/i, highBarrier: true },
  { name: "ISO 3834", re: /\bISO[\s-]?3834\b/i, highBarrier: true },
  { name: "ISO 9001", re: /\bISO[\s-]?9001\b/i, highBarrier: false },
  { name: "ISO 14001", re: /\bISO[\s-]?14001\b/i, highBarrier: false },
  { name: "ISO 45001", re: /\bISO[\s-]?45001\b/i, highBarrier: false },
  { name: "Achilles", re: /\bachilles\b/i, highBarrier: false },
  { name: "Sentral godkjenning", re: /sentral[t]? godkjenn/i, highBarrier: false },
  { name: "Mesterbedrift", re: /mesterbedrift/i, highBarrier: false },
];
export const HIGH_BARRIER_CERTS = new Set(CERT_PATTERNS.filter((c) => c.highBarrier).map((c) => c.name));

// R&D signals (so.tech.rnd_intensity — fact rnd.signals). Patents are
// deliberately excluded: patent facts are owned by so.tech.patent_portfolio (§2.6).
const RND_FUNCTION = [
  /forskning og utvikling|\bFoU\b/i,
  /\bR&D\b|research (and|&) development/i,
  /recherche et développement|\bR&D\b/i,
  /forschung und entwicklung|\bF&E\b/i,
  /(produktutvikling|product development|développement produit|produktentwicklung)/i,
  /(egen|eget|egne|own|in-?house|internt?)\s+(utviklingsavdeling|development (team|department)|bureau d'études|entwicklungsabteilung)/i,
  /bureau d'études/i,
];
const RESEARCH_COLLAB = [
  /\bSINTEF\b/,
  /\bFraunhofer\b/i,
  /\bNTNU\b/,
  /(universit(et|y|é|ät)|høgskole|institutt for)/i,
  /research (project|collaboration|partnership)/i,
  /forskningsprosjekt/i,
];
const PUBLIC_GRANTS = [
  /innovasjon norge/i,
  /forskningsrådet/i,
  /\bHorizon (Europe|2020)\b/i,
  /\bEIC\b (grant|accelerator)/i,
  /\bZIM\b/,
  /bpifrance/i,
  /skattefunn/i,
  /\bEnova\b/i,
];

// External recognition (so.diff.technical_authority — fact web.technical_authority).
const AWARDS = [
  /(innovation|innovasjons?|design)\s?(award|pris|prisen|preis|prix)/i,
  /\biF Design\b/i,
  /red dot/i,
  /\bTOP\s?100\b/,
  /årets (bedrift|leverandør|gründer)/i,
  /gaselle(bedrift)?/i,
  /award[- ]winning|prisbelønt|prisvinnende|preisgekrönt|primé/i,
];
const STANDARDS_COMMITTEE = [
  /(standard(iserings)?s?komit|standards committee|normenausschuss|comité de normalisation)/i,
  /\b(CEN|ISO|IEC)\/TC\s?\d+/i,
  /medlem av .{0,40}(komité|utvalg|committee)/i,
];
const PUBLICATIONS = [
  /(fagartik|whitepaper|white paper|conference paper|scientific (paper|publication)|publikasjon|fachartikel|article scientifique)/i,
  /(foredrag|keynote|presenterte på|presented at)\s.{0,40}(konferanse|conference|kongress)/i,
];

// Self-published leadership claims (so.diff.niche_leadership — fact web.niche_leadership).
const LEADERSHIP_CLAIMS = [
  /(markedsleder|market leader|marktführer|leader du marché|markedsledende)/i,
  /(ledende|leading|führend|leader)\s+(leverandør|produsent|supplier|manufacturer|producer|anbieter|hersteller|fournisseur|fabricant)/i,
  /(størst|largest|biggest|größte|plus grand)[a-zé]*\s+(i|in|innen|within|de|d')\s?/i,
  /(en av|one of)\s.{0,30}(største|largest|leading|ledende)/i,
];

// Hiring / workforce (aq.ops.workforce_resilience — fact web.workforce).
const HIRING = [
  /ledige stillinger/i,
  /vi søker/i,
  /(job|stilling|karriere|career)s? (openings?|vacanc)/i,
  /join (our|the) team/i,
  /nous recrutons/i,
  /offres? d'emploi/i,
  /stellenangebote|offene stellen|wir suchen/i,
  /vi ansætter|ledige job/i,
  /now hiring/i,
];
const APPRENTICESHIP = [
  /lærling(er|plass|ordning)?/i,
  /apprentice(ship)?s?/i,
  /apprenti(ssage)?s?/i,
  /ausbildung(splatz|splätze)?|auszubildende/i,
  /opplæringsbedrift|godkjent lærebedrift/i,
  /\belev(plass|er)\b/i,
  /alternance/i,
];

// Engineering-role keywords (so.tech.engineering_talent — fact jobs.engineering_share).
const ENGINEERING_ROLES = [
  /ingeniør/i,
  /\bengineer(ing)?\b/i,
  /ingénieur/i,
  /\bingenieur\b/i,
  /sivilingeniør/i,
  /(software|embedded|mechanical|electrical|automation)\s+(developer|engineer)/i,
  /utvikler/i,
  /konstruktør/i,
  /\bM\.?Sc\b/,
  /automatiker/i,
  /teknisk (leder|sjef|ansvarlig)/i,
];
const GENERIC_ROLES = [
  /montør/i,
  /rørlegger/i,
  /plumber/i,
  /elektriker/i,
  /electrician/i,
  /mekaniker/i,
  /operatør/i,
  /operator/i,
  /(selger|sales (rep|manager)|vendeur|verkäufer)/i,
  /prosjektleder|project manager|chef de projet|projektleiter/i,
  /servicetekniker|service technician|technicien/i,
  /lagermedarbeider|warehouse/i,
  /driftsleder/i,
];

// Digital sales channel (aq.ops.digital_maturity — fact web.digital_channel).
const DIGITAL_CHANNEL = [
  /nettbutikk/i,
  /web ?shop/i,
  /online (shop|store|butikk)/i,
  /boutique en ligne/i,
  /e-?commerce/i,
  /konfigurator|configurator|configurateur/i,
  /(bestill|book|order|commande[rz]?)\s?(online|på nett|en ligne)/i,
  /kundeportal|customer portal|kundenportal/i,
];

// Export orientation (so.story.scalability — fact story.scalability).
const EXPORT_SIGNALS = [
  /\beksport(erer)?\b/i,
  /\bexport(s|ing|e)?\b/i,
  /(worldwide|verdensomspennende|weltweit|dans le monde entier|globalt?)/i,
  /(distributors?|forhandlere|distributeurs|händler)\s+(in|i|dans|en)\s/i,
  /(kunder|customers|clients|kunden)\s+(i|in|dans|en)\s+(over\s+)?\d+\s+(land|countries|pays|länder)/i,
  /international[e]?\s+(markets?|marked|kunder|presence|présence)/i,
];

// Own products vs services (so.diff.product_uniqueness — fact web.product_uniqueness).
const OWN_PRODUCTS = [
  /(våre|vores|our|unsere|nos)\s+produkt/i,
  /produktsortiment|product range|gamme de produits|produktpalette/i,
  /(egenutviklede?|selvutviklede?|self-?developed|proprietary|eigenentwickelt)/i,
  /(vi produserer|we (produce|manufacture)|nous fabriquons|wir produzieren|wir fertigen)/i,
  /produktkatalog|product catalog(ue)?|catalogue produits/i,
  /\bvaremerke\b|\btrademark\b|®/,
];
const SERVICES_WORDS = [
  /(våre|our|unsere|nos)\s+(tjenester|services|ydelser|leistungen)/i,
  /(vi (tilbyr|leverer|utfører))\s/i,
  /(we (offer|provide|deliver))\s/i,
  /(nous (proposons|offrons))\s/i,
  /dienstleistung/i,
  /entreprenørtjenester/i,
];

// Founding-year claim (corroborates registry incorporation date).
const FOUNDING = [
  /(grunnlagt|etablert|stiftet|founded|established|est\.|siden|since|depuis|fondée?|fondé|gegründet|seit)\s*(?:i|in|en)?\s*(\d{4})/i,
];

// ------------------------------------------------------------ extraction

export function extractWebFacts(pages: PageText[], ctx: ExtractContext, fetchedAt: string): WebFact[] {
  const facts: WebFact[] = [];
  const add = (key: WebFactKey, value: string, hits: Hit[]) => {
    facts.push({ key, value, evidence: evidence(hits), fetchedAt });
  };
  const homepage = pages[0];
  if (!homepage) return facts;

  // crawl meta — the "we looked" fact that absence-based rungs require.
  add("crawl", JSON.stringify({ pagesFetched: pages.length, homepageOk: true }), [
    { url: homepage.url, snippet: `Crawled ${pages.length} page(s) of the company website`, match: "" },
  ]);

  // Recurring-revenue commitments.
  const serviceHits = findHits(pages, SERVICE_CONTRACT);
  const rentalHits = findHits(pages, RENTAL);
  if (serviceHits.length > 0 || rentalHits.length > 0) {
    add("revenue_model", "aftermarket", [...serviceHits, ...rentalHits].slice(0, 3));
  }

  // Own products vs services.
  const productHits = findHits(pages, OWN_PRODUCTS);
  const serviceWordHits = findHits(pages, SERVICES_WORDS);
  const shopHits = findHits(pages, DIGITAL_CHANNEL);
  if (productHits.length > 0) {
    const branded = productHits.length >= 2 || shopHits.length > 0;
    add(
      "product_offering",
      branded ? "branded_products" : "products_and_services",
      productHits.slice(0, 3),
    );
  } else if (serviceWordHits.length > 0) {
    add("product_offering", "services_only", serviceWordHits.slice(0, 2));
  }
  // No product/service words at all → offering stays unknown (fact omitted).

  // revenue_model fallback classification once offering is known.
  if (serviceHits.length === 0 && rentalHits.length === 0) {
    if (productHits.length > 0 && serviceWordHits.length > 0) {
      add("revenue_model", "mixed", [...productHits.slice(0, 1), ...serviceWordHits.slice(0, 1)]);
    } else if (serviceWordHits.length > 0 || productHits.length > 0) {
      add("revenue_model", "project_services", (serviceWordHits.length > 0 ? serviceWordHits : productHits).slice(0, 2));
    }
  }

  // Qualification barriers.
  const qualHits = findHits(pages, QUALIFICATION);
  add(
    "qualification_barriers",
    qualHits.length > 0 ? "qualified_into_customers" : "none_found",
    qualHits.length > 0
      ? qualHits.slice(0, 3)
      : [{ url: homepage.url, snippet: "No customer-qualification or design-in statements found on the crawled pages", match: "" }],
  );

  // Installed base / aftermarket demand.
  const baseClaims = findHits(pages, FIELD_BASE_CLAIM);
  const sparesHits = findHits(pages, SPARES);
  const networkHits = findHits(pages, SERVICE_NETWORK);
  if (baseClaims.length > 0) {
    add("installed_base", "claimed_base", baseClaims.slice(0, 2));
  } else if (sparesHits.length > 0 || networkHits.length > 0) {
    add("installed_base", "aftermarket_presence", [...sparesHits, ...networkHits].slice(0, 3));
  } else {
    add("installed_base", "none_found", [
      { url: homepage.url, snippet: "No spare-parts, service-network or installed-base references found on the crawled pages", match: "" },
    ]);
  }

  // Contract visibility.
  const multiYearHits = findHits(pages, MULTI_YEAR_CONTRACT);
  const partnerHits = findHits(pages, PARTNERSHIP);
  add(
    "contract_visibility",
    multiYearHits.length > 0 ? "multi_year_evidence" : partnerHits.length > 0 ? "partnerships_claimed" : "none_found",
    multiYearHits.length > 0
      ? multiYearHits.slice(0, 3)
      : partnerHits.length > 0
        ? partnerHits.slice(0, 3)
        : [{ url: homepage.url, snippet: "No framework agreements, awarded tenders or partnerships found on the crawled pages", match: "" }],
  );

  // Certification claims.
  const certHits: Hit[] = [];
  const certNames: string[] = [];
  const certHighBarrier: string[] = [];
  for (const cert of CERT_PATTERNS) {
    const hits = findHits(pages, [cert.re], 1);
    if (hits.length > 0) {
      certNames.push(cert.name);
      if (cert.highBarrier) certHighBarrier.push(cert.name);
      certHits.push(hits[0]);
    }
  }
  add(
    "certifications",
    JSON.stringify({ names: certNames, highBarrier: certHighBarrier }),
    certNames.length > 0
      ? certHits.slice(0, 4)
      : [{ url: homepage.url, snippet: "No certification references found on the crawled pages", match: "" }],
  );

  // R&D signals.
  const rndCats: string[] = [];
  const rndHits: Hit[] = [];
  for (const [cat, patterns] of [
    ["rnd_function", RND_FUNCTION],
    ["research_collaboration", RESEARCH_COLLAB],
    ["public_grants", PUBLIC_GRANTS],
  ] as const) {
    const hits = findHits(pages, patterns, 1);
    if (hits.length > 0) {
      rndCats.push(cat);
      rndHits.push(hits[0]);
    }
  }
  add(
    "rnd_signals",
    JSON.stringify(rndCats),
    rndCats.length > 0
      ? rndHits
      : [{ url: homepage.url, snippet: "No R&D function, research collaboration or public-grant references found on the crawled pages", match: "" }],
  );

  // External-recognition signals.
  const authCats: string[] = [];
  const authHits: Hit[] = [];
  for (const [cat, patterns] of [
    ["awards", AWARDS],
    ["standards_committee", STANDARDS_COMMITTEE],
    ["publications", PUBLICATIONS],
  ] as const) {
    const hits = findHits(pages, patterns, 1);
    if (hits.length > 0) {
      authCats.push(cat);
      authHits.push(hits[0]);
    }
  }
  add(
    "authority_signals",
    JSON.stringify(authCats),
    authCats.length > 0
      ? authHits
      : [{ url: homepage.url, snippet: "No awards, committee seats or technical publications found on the crawled pages", match: "" }],
  );

  // Leadership self-claims (kept verbatim, uncorroborated).
  const leadHits = findHits(pages, LEADERSHIP_CLAIMS);
  add(
    "leadership_claims",
    JSON.stringify(leadHits.map((h) => h.match.trim()).slice(0, 3)),
    leadHits.length > 0
      ? leadHits.slice(0, 3)
      : [{ url: homepage.url, snippet: "No niche-leadership claims found on the crawled pages", match: "" }],
  );

  // Hiring / apprenticeships.
  const hiringHits = findHits(pages, HIRING);
  const apprenticeHits = findHits(pages, APPRENTICESHIP);
  add(
    "hiring",
    apprenticeHits.length > 0 && hiringHits.length > 0
      ? "apprenticeship_and_hiring"
      : hiringHits.length > 0 || apprenticeHits.length > 0
        ? "hiring_active"
        : "none_found",
    [...apprenticeHits, ...hiringHits].slice(0, 3).length > 0
      ? [...apprenticeHits, ...hiringHits].slice(0, 3)
      : [{ url: homepage.url, snippet: "No open positions or apprenticeship programs found on the crawled pages", match: "" }],
  );

  // Engineering-role mix (only meaningful when any role words are present).
  let engineering = 0;
  let total = 0;
  const roleHits: Hit[] = [];
  for (const page of pages) {
    for (const re of ENGINEERING_ROLES) {
      const m = new RegExp(re.source, re.flags + (re.flags.includes("g") ? "" : "g")).exec(page.text);
      if (m) {
        engineering++;
        total++;
        if (roleHits.length < 2) roleHits.push({ url: page.url, snippet: snippetAround(page.text, m.index, m[0].length), match: m[0] });
      }
    }
    for (const re of GENERIC_ROLES) {
      if (new RegExp(re.source, re.flags).test(page.text)) total++;
    }
  }
  if (total > 0) {
    add(
      "engineering_roles",
      JSON.stringify({ engineering, total }),
      roleHits.length > 0
        ? roleHits
        : [{ url: homepage.url, snippet: "Role keywords found on the crawled pages, none engineering-specific", match: "" }],
    );
  }

  // Digital sales channel.
  add(
    "digital_channel",
    shopHits.length > 0 ? "shop_or_configurator" : "none_found",
    shopHits.length > 0
      ? shopHits.slice(0, 2)
      : [{ url: homepage.url, snippet: "No web shop, configurator or customer portal found on the crawled pages", match: "" }],
  );

  // Export orientation.
  const exportHits = findHits(pages, EXPORT_SIGNALS);
  const languages = ctx.languageCount ?? 1;
  add(
    "export_orientation",
    JSON.stringify({ languages, exportSignals: exportHits.map((h) => h.match.trim()).slice(0, 3) }),
    exportHits.length > 0
      ? exportHits.slice(0, 3)
      : [{ url: homepage.url, snippet: `Site offered in ${languages} language(s); no explicit export references found`, match: "" }],
  );

  // Founding-year claim.
  for (const page of pages) {
    const m = FOUNDING[0].exec(page.text);
    if (m) {
      const year = Number(m[2]);
      const now = new Date(fetchedAt).getUTCFullYear() || new Date().getUTCFullYear();
      if (year >= 1800 && year <= now) {
        add("founding_year_claim", String(year), [
          { url: page.url, snippet: snippetAround(page.text, m.index, m[0].length), match: m[0] },
        ]);
        break;
      }
    }
  }

  // Officer cross-check: registry names appearing on the company's own site.
  // Corroboration of already-held public-register data only — no new
  // personal data is extracted or stored (security charter §7.3.3).
  const names = (ctx.officerNames ?? []).filter((n) => n.trim().length >= 7);
  if (names.length > 0) {
    const matched: string[] = [];
    const officerHits: Hit[] = [];
    for (const name of names) {
      const re = new RegExp(name.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"), "i");
      for (const page of pages) {
        const m = re.exec(page.text);
        if (m) {
          matched.push(name);
          if (officerHits.length < 3) officerHits.push({ url: page.url, snippet: snippetAround(page.text, m.index, m[0].length), match: m[0] });
          break;
        }
      }
    }
    if (matched.length > 0) {
      add("officers_corroborated", JSON.stringify(matched), officerHits);
    }
  }

  return facts;
}

// ------------------------------------------------------------ robots.txt

export interface RobotsRules {
  /** Longest-match allow/disallow per Google semantics (simplified). */
  isAllowed(path: string): boolean;
}

/**
 * Minimal robots.txt parser (charter §5.5: honor robots for anything beyond
 * a single homepage probe). Applies the most specific group: our UA token
 * ("dealdigga") if present, else "*". Longest matching rule wins; ties go to
 * allow. Empty disallow = allow all.
 */
export function parseRobots(body: string, userAgentToken = "dealdigga"): RobotsRules {
  interface Group {
    agents: string[];
    rules: { allow: boolean; path: string }[];
  }
  const groups: Group[] = [];
  let current: Group | null = null;
  let lastWasAgent = false;
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const idx = line.indexOf(":");
    if (idx === -1) continue;
    const field = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (field === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else if (field === "disallow" || field === "allow") {
      if (current) current.rules.push({ allow: field === "allow", path: value });
      lastWasAgent = false;
    } else {
      lastWasAgent = false;
    }
  }

  const ua = userAgentToken.toLowerCase();
  const specific = groups.filter((g) => g.agents.some((a) => a !== "*" && ua.includes(a)));
  const generic = groups.filter((g) => g.agents.includes("*"));
  const active = specific.length > 0 ? specific : generic;
  const rules = active.flatMap((g) => g.rules).filter((r) => r.path !== "");

  return {
    isAllowed(path: string): boolean {
      let best: { allow: boolean; len: number } | undefined;
      for (const rule of rules) {
        // Support trailing wildcard only (the common case); '$' anchors ignored.
        const rulePath = rule.path.replace(/\$$/, "");
        const star = rulePath.indexOf("*");
        const prefix = star === -1 ? rulePath : rulePath.slice(0, star);
        if (path.startsWith(prefix)) {
          const len = rulePath.length;
          if (!best || len > best.len || (len === best.len && rule.allow)) {
            best = { allow: rule.allow, len };
          }
        }
      }
      return best ? best.allow : true;
    },
  };
}

// ------------------------------------------------------------ link selection

const LINK_CATEGORIES: { category: string; re: RegExp; priority: number }[] = [
  { category: "about", re: /(about|om[-_ ]?(oss|os|virksomheden)?$|om-oss|a-?propos|qui-sommes|ueber|uber|unternehmen|entreprise|selskapet|firma|historie|history)/i, priority: 1 },
  { category: "products", re: /(produkt|product|produit|sortiment|katalog|catalog|gamme|solutions|løsninger)/i, priority: 2 },
  { category: "services", re: /(tjenester|service|ydelser|leistungen|prestations)/i, priority: 3 },
  { category: "quality", re: /(kvalitet|quality|qualit|zertifi|sertifi|certifi|hms|hse)/i, priority: 4 },
  { category: "careers", re: /(karriere|career|jobb|job|stilling|ledige|recrut|emploi|stellen|arbeide?[- ]hos)/i, priority: 5 },
  { category: "references", re: /(referan|reference|kunder|clients|kundenliste|referenz|prosjekt|projekt|project|realisation)/i, priority: 6 },
  { category: "contact", re: /(kontakt|contact|impressum|mentions-legales|imprint)/i, priority: 7 },
];

/**
 * Pick up to `max` same-host subpages from homepage HTML, one per category,
 * by URL-path and anchor-text keywords. Deterministic ordering.
 */
export function selectSubpages(homepageUrl: string, html: string, max = 5): string[] {
  const base = new URL(homepageUrl);
  const seen = new Map<string, { category: string; priority: number }>();
  const anchorRe = /<a\s[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]{0,120}?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = anchorRe.exec(html)) !== null) {
    const href = m[1].trim();
    if (/^(mailto:|tel:|javascript:)/i.test(href)) continue;
    let url: URL;
    try {
      url = new URL(href, base);
    } catch {
      continue;
    }
    if (url.hostname !== base.hostname) continue;
    if (!/^https?:$/.test(url.protocol)) continue;
    if (/\.(pdf|jpg|jpeg|png|gif|svg|webp|zip|docx?|xlsx?|mp4)$/i.test(url.pathname)) continue;
    url.hash = "";
    url.search = "";
    const key = url.toString();
    if (key === homepageUrl || key === homepageUrl + "/") continue;
    const anchorText = m[2].replace(/<[^>]+>/g, " ");
    const haystack = `${url.pathname} ${anchorText}`;
    for (const cat of LINK_CATEGORIES) {
      if (cat.re.test(haystack)) {
        const existing = seen.get(key);
        if (!existing || cat.priority < existing.priority) {
          seen.set(key, { category: cat.category, priority: cat.priority });
        }
        break;
      }
    }
  }
  // One page per category, in priority order.
  const byCategory = new Map<string, string>();
  const sorted = [...seen.entries()].sort((a, b) => a[1].priority - b[1].priority);
  for (const [url, meta] of sorted) {
    if (!byCategory.has(meta.category)) byCategory.set(meta.category, url);
  }
  return [...byCategory.values()].slice(0, max);
}
