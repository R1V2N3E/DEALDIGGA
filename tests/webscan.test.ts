import { describe, expect, it } from "vitest";
import {
  detectLanguageCount,
  extractWebFacts,
  htmlToText,
  parseRobots,
  selectSubpages,
  type PageText,
} from "@/connectors/webscan-extract";
import { websiteFromEmail } from "@/connectors/webscan";
import { politeFetch } from "@/connectors/http";
import { computeDealScore } from "@/scoring";
import type { BuyBox, NormalizedCompany, Provenance, WebFact } from "@/lib/types";
import { DEFAULT_DIMENSION_WEIGHTS } from "@/lib/types";

/**
 * Webscan enrichment (P1-05): fixture-based tests for the deterministic
 * extractors, robots.txt handling, SSRF conformance of the crawl path, and
 * the web-fact-fed scoring factors. No network calls anywhere.
 */

const FETCHED_AT = "2026-07-01T00:00:00Z";
const AS_OF = new Date("2026-07-01");

// ---------------------------------------------------------------- fixtures

const HOMEPAGE_HTML = `<!doctype html>
<html lang="no"><head>
<title>Fixture Maskinering AS – CNC-maskinering og egne produkter</title>
<link rel="alternate" hreflang="no" href="https://fixture.example/no/" />
<link rel="alternate" hreflang="en" href="https://fixture.example/en/" />
<link rel="alternate" hreflang="de" href="https://fixture.example/de/" />
<style>.x { color: red }</style>
<script>console.log("tracking noise");</script>
</head><body>
<nav>
  <a href="/om-oss">Om oss</a>
  <a href="/produkter">Produkter</a>
  <a href="/kvalitet">Kvalitet og sertifiseringer</a>
  <a href="/karriere">Ledige stillinger</a>
  <a href="https://external.example/partner">Partner</a>
  <a href="/brosjyre.pdf">Brosjyre</a>
</nav>
<main>
  <h1>V&aring;re produkter holder norsk industri i gang</h1>
  <p>Fixture Maskinering AS er en ledende leverand&oslash;r av presisjonsdeler til
  offshoreindustrien. Vi produserer egenutviklede komponenter og har over
  2 500 installasjoner i drift langs kysten.</p>
  <p>Vi tilbyr serviceavtaler og har et eget servicenettverk med d&oslash;gnvakt.
  Reservedeler sendes fra eget lager innen 24 timer.</p>
  <p>Bedriften er sertifisert etter ISO 9001 og EN 1090, og er godkjent
  leverand&oslash;r hos flere store operat&oslash;rer. V&aring;r rammeavtale med
  Fixture Offshore ble fornyet i fjor.</p>
  <p>Vi eksporterer til kunder i over 12 land.</p>
  <p>Nettbutikk: bestill slitedeler online i v&aring;r kundeportal.</p>
</main>
<footer>&copy; 2026 Fixture Maskinering AS</footer>
</body></html>`;

const ABOUT_HTML = `<html><head><title>Om oss</title></head><body>
<p>Selskapet ble grunnlagt i 1998 av Ola Nordmann, som fortsatt er daglig leder.</p>
<p>Vi har en egen utviklingsavdeling som samarbeider med SINTEF om nye
belegg for subsea-komponenter, delfinansiert av Innovasjon Norge.</p>
<p>I 2024 mottok vi Norsk Industris innovasjonspris.</p>
</body></html>`;

const CAREERS_HTML = `<html><head><title>Karriere</title></head><body>
<p>Vi s&oslash;ker: CNC-operat&oslash;r, automasjonsingeni&oslash;r og
serviceingeni&oslash;r. Fixture Maskinering er godkjent l&aelig;rebedrift og
har til enhver tid 4 l&aelig;rlinger.</p>
</body></html>`;

function fixturePages(): PageText[] {
  return [
    { url: "https://fixture.example/", text: htmlToText(HOMEPAGE_HTML) },
    { url: "https://fixture.example/om-oss", text: htmlToText(ABOUT_HTML) },
    { url: "https://fixture.example/karriere", text: htmlToText(CAREERS_HTML) },
  ];
}

function factsByKey(facts: WebFact[]): Map<string, WebFact> {
  return new Map(facts.map((f) => [f.key, f]));
}

// ---------------------------------------------------------------- html/text

describe("htmlToText", () => {
  it("strips markup, scripts and styles, decodes entities", () => {
    const text = htmlToText(HOMEPAGE_HTML);
    expect(text).toContain("Våre produkter");
    expect(text).toContain("ledende leverandør");
    expect(text).not.toContain("tracking noise");
    expect(text).not.toContain("color: red");
    expect(text).not.toContain("<p>");
  });
});

describe("detectLanguageCount", () => {
  it("counts hreflang alternates", () => {
    expect(detectLanguageCount(HOMEPAGE_HTML)).toBe(3);
  });
  it("defaults to 1 for single-language sites", () => {
    expect(detectLanguageCount("<html><body>hei</body></html>")).toBe(1);
  });
});

// ---------------------------------------------------------------- robots

describe("parseRobots", () => {
  it("honors generic disallow rules", () => {
    const robots = parseRobots("User-agent: *\nDisallow: /admin/\nDisallow: /intern");
    expect(robots.isAllowed("/admin/panel")).toBe(false);
    expect(robots.isAllowed("/intern-info")).toBe(false);
    expect(robots.isAllowed("/produkter")).toBe(true);
  });

  it("applies the most specific matching rule (longest match wins)", () => {
    const robots = parseRobots("User-agent: *\nDisallow: /shop/\nAllow: /shop/public/");
    expect(robots.isAllowed("/shop/cart")).toBe(false);
    expect(robots.isAllowed("/shop/public/catalog")).toBe(true);
  });

  it("prefers a group naming our UA token over the wildcard group", () => {
    const robots = parseRobots(
      "User-agent: *\nDisallow: /\n\nUser-agent: dealscout\nDisallow: /private/",
      "dealscout",
    );
    expect(robots.isAllowed("/om-oss")).toBe(true);
    expect(robots.isAllowed("/private/x")).toBe(false);
  });

  it("blocks everything on 'Disallow: /' and allows all on empty robots", () => {
    expect(parseRobots("User-agent: *\nDisallow: /").isAllowed("/any")).toBe(false);
    expect(parseRobots("").isAllowed("/any")).toBe(true);
  });

  it("treats wildcard rules conservatively (over-blocks, never under-blocks)", () => {
    // Mid-pattern wildcards fall back to the prefix before the * — stricter
    // than Google semantics, which is the polite failure direction.
    expect(parseRobots("User-agent: *\nDisallow: /*.json").isAllowed("/api.json")).toBe(false);
    expect(parseRobots("User-agent: *\nDisallow: /api*").isAllowed("/api/v1")).toBe(false);
    expect(parseRobots("User-agent: *\nDisallow: /api*").isAllowed("/products")).toBe(true);
  });
});

// ---------------------------------------------------------------- links

describe("selectSubpages", () => {
  it("selects same-host category pages, skipping externals and binaries", () => {
    const pages = selectSubpages("https://fixture.example/", HOMEPAGE_HTML, 5);
    expect(pages).toContain("https://fixture.example/om-oss");
    expect(pages).toContain("https://fixture.example/produkter");
    expect(pages).toContain("https://fixture.example/karriere");
    expect(pages.some((p) => p.includes("external.example"))).toBe(false);
    expect(pages.some((p) => p.endsWith(".pdf"))).toBe(false);
    expect(pages.length).toBeLessThanOrEqual(5);
  });

  it("caps the number of selected pages", () => {
    expect(selectSubpages("https://fixture.example/", HOMEPAGE_HTML, 2).length).toBeLessThanOrEqual(2);
  });
});

// ---------------------------------------------------------------- extraction

describe("extractWebFacts", () => {
  const facts = factsByKey(
    extractWebFacts(fixturePages(), { officerNames: ["Ola Nordmann"], languageCount: 3 }, FETCHED_AT),
  );

  it("every fact carries evidence with a URL and snippet (grounding contract)", () => {
    for (const fact of facts.values()) {
      expect(fact.evidence.length, `fact ${fact.key} has evidence`).toBeGreaterThan(0);
      for (const ev of fact.evidence) {
        expect(ev.url).toMatch(/^https:\/\/fixture\.example/);
        expect(ev.snippet.length).toBeGreaterThan(0);
      }
      expect(fact.fetchedAt).toBe(FETCHED_AT);
    }
  });

  it("classifies the revenue model from service contracts and rental terms", () => {
    expect(facts.get("revenue_model")?.value).toBe("aftermarket");
    expect(facts.get("revenue_model")?.evidence[0].snippet).toMatch(/serviceavtale/i);
  });

  it("detects an installed base claim", () => {
    expect(facts.get("installed_base")?.value).toBe("claimed_base");
    expect(facts.get("installed_base")?.evidence[0].snippet).toMatch(/2 500 installasjoner/);
  });

  it("finds qualification barriers (approved-supplier statements)", () => {
    expect(facts.get("qualification_barriers")?.value).toBe("qualified_into_customers");
  });

  it("finds framework-agreement evidence", () => {
    expect(facts.get("contract_visibility")?.value).toBe("multi_year_evidence");
    expect(facts.get("contract_visibility")?.evidence[0].snippet).toMatch(/rammeavtale/i);
  });

  it("collects certification claims and separates high-barrier ones", () => {
    const parsed = JSON.parse(facts.get("certifications")!.value) as {
      names: string[];
      highBarrier: string[];
    };
    expect(parsed.names).toContain("ISO 9001");
    expect(parsed.names).toContain("EN 1090");
    expect(parsed.highBarrier).toContain("EN 1090");
    expect(parsed.highBarrier).not.toContain("ISO 9001");
  });

  it("detects R&D signals by category", () => {
    const cats = JSON.parse(facts.get("rnd_signals")!.value) as string[];
    expect(cats).toContain("rnd_function");
    expect(cats).toContain("research_collaboration");
    expect(cats).toContain("public_grants");
  });

  it("detects awards as authority signals", () => {
    const cats = JSON.parse(facts.get("authority_signals")!.value) as string[];
    expect(cats).toContain("awards");
  });

  it("records self-published leadership claims verbatim", () => {
    const claims = JSON.parse(facts.get("leadership_claims")!.value) as string[];
    expect(claims.length).toBeGreaterThan(0);
    expect(claims[0].toLowerCase()).toContain("ledende");
  });

  it("classifies hiring with apprenticeships", () => {
    expect(facts.get("hiring")?.value).toBe("apprenticeship_and_hiring");
  });

  it("counts engineering vs generic role keywords", () => {
    const mix = JSON.parse(facts.get("engineering_roles")!.value) as {
      engineering: number;
      total: number;
    };
    expect(mix.engineering).toBeGreaterThan(0);
    expect(mix.total).toBeGreaterThan(mix.engineering); // CNC-operatør counts as generic
  });

  it("detects a digital sales channel", () => {
    expect(facts.get("digital_channel")?.value).toBe("shop_or_configurator");
  });

  it("extracts export orientation with language count", () => {
    const parsed = JSON.parse(facts.get("export_orientation")!.value) as {
      languages: number;
      exportSignals: string[];
    };
    expect(parsed.languages).toBe(3);
    expect(parsed.exportSignals.length).toBeGreaterThan(0);
  });

  it("extracts the founding-year claim", () => {
    expect(facts.get("founding_year_claim")?.value).toBe("1998");
    expect(facts.get("founding_year_claim")?.evidence[0].snippet).toMatch(/grunnlagt i 1998/i);
  });

  it("cross-checks registry officer names against the site (no new personal data)", () => {
    const matched = JSON.parse(facts.get("officers_corroborated")!.value) as string[];
    expect(matched).toEqual(["Ola Nordmann"]);
  });

  it("returns absence findings (none_found) instead of omitting negative facts", () => {
    const bare = factsByKey(
      extractWebFacts(
        [{ url: "https://empty.example/", text: "Velkommen til vår hjemmeside." }],
        {},
        FETCHED_AT,
      ),
    );
    expect(bare.get("qualification_barriers")?.value).toBe("none_found");
    expect(bare.get("installed_base")?.value).toBe("none_found");
    expect(bare.get("hiring")?.value).toBe("none_found");
    // Positive-evidence-only facts stay absent instead of guessing.
    expect(bare.get("revenue_model")).toBeUndefined();
    expect(bare.get("founding_year_claim")).toBeUndefined();
    expect(bare.get("officers_corroborated")).toBeUndefined();
  });
});

// ---------------------------------------------------------------- crawl politeness / SSRF

describe("webscan politeness and SSRF conformance", () => {
  it("politeFetch rejects private/loopback hosts in publicWeb mode without fetching", async () => {
    await expect(politeFetch("http://127.0.0.1/x", { publicWeb: true })).rejects.toThrow(/forbidden/i);
    await expect(politeFetch("http://192.168.1.10/", { publicWeb: true })).rejects.toThrow(/forbidden/i);
    await expect(politeFetch("http://169.254.169.254/meta", { publicWeb: true })).rejects.toThrow(/forbidden/i);
  });

  it("politeFetch refuses calls that declare neither allowlist nor publicWeb", async () => {
    await expect(politeFetch("https://example.com/")).rejects.toThrow(/allowedHosts|publicWeb/);
  });

  it("derives websites only from non-generic e-mail domains", () => {
    expect(websiteFromEmail("post@fixturemaskinering.no")).toBe("https://fixturemaskinering.no");
    expect(websiteFromEmail("ola@gmail.com")).toBeUndefined();
    expect(websiteFromEmail("firma@online.no")).toBeUndefined();
    expect(websiteFromEmail(null)).toBeUndefined();
    expect(websiteFromEmail("not-an-email")).toBeUndefined();
  });
});

// ---------------------------------------------------------------- scoring integration

const prov: Provenance = { source: "brreg", ref: "test://fixture", fetchedAt: "2026-06-20T00:00:00Z" };

function enrichedCompany(): NormalizedCompany {
  const webFacts = extractWebFacts(
    fixturePages(),
    { officerNames: ["Ola Nordmann"], languageCount: 3 },
    FETCHED_AT,
  );
  return {
    registryKey: "NO:000000000",
    country: "NO",
    name: { value: "Fixture Maskinering AS", prov },
    status: { value: "active", prov },
    industry: { value: { code: "25.620", system: "NACE", label: "Maskinering" }, prov },
    incorporated: { value: "1998-04-01", prov },
    employees: { value: { count: 45 }, prov },
    officers: {
      list: [
        { name: "Ola Nordmann", role: "Daglig leder", roleCode: "DAGL", birthYear: 1961, active: true },
        { name: "Kari Nordmann", role: "Styrets leder", roleCode: "LEDE", birthYear: 1963, active: true },
      ],
      prov,
    },
    financials: {
      years: [
        {
          year: 2024,
          currency: "NOK",
          revenue: 95_000_000,
          netIncome: 9_000_000,
          equity: 30_000_000,
          totalAssets: 70_000_000,
        },
      ],
      prov,
    },
    ownership: { value: { inGroup: false, ownedByNaturalPersons: true }, prov },
    website: { value: "https://fixture.example", prov },
    webSignal: {
      url: "https://fixture.example",
      ok: true,
      httpStatus: 200,
      copyrightYear: 2026,
      fetchedAt: FETCHED_AT,
    },
    webFacts,
  };
}

const buyBox: BuyBox = {
  countries: ["NO"],
  naceCodes: ["25.6"],
  keywords: ["maskinering"],
  employeesMin: 10,
  employeesMax: 250,
  profitMinEur: 300_000,
  profitMaxEur: 10_000_000,
  weights: DEFAULT_DIMENSION_WEIGHTS,
};

describe("web-fact-fed scoring factors", () => {
  const enriched = computeDealScore(enrichedCompany(), buyBox, AS_OF);
  const registryOnly = computeDealScore({ ...enrichedCompany(), webFacts: undefined, webSignal: undefined }, buyBox, AS_OF);

  it("web facts activate previously-missing factors", () => {
    const ids = new Set(enriched.factors.map((f) => f.signalId));
    for (const id of [
      "aq.fin.revenue_quality",
      "aq.dur.switching_costs",
      "aq.dur.installed_base",
      "aq.dur.contract_visibility",
      "aq.ops.workforce_resilience",
      "so.tech.rnd_intensity",
      "so.tech.engineering_talent",
      "so.diff.product_uniqueness",
      "so.diff.niche_leadership",
      "so.diff.technical_authority",
      "so.diff.certification_depth",
      "so.story.scalability",
    ]) {
      expect(ids.has(id), `${id} computed`).toBe(true);
    }
    const registryIds = new Set(registryOnly.factors.map((f) => f.signalId));
    expect(registryIds.has("aq.dur.switching_costs")).toBe(false);
    expect(registryIds.has("so.tech.rnd_intensity")).toBe(false);
  });

  it("every web-fed factor keeps provenance + evidence-backed reason", () => {
    const webFed = enriched.factors.filter((f) => f.provenance.some((p) => p.source === "websignal"));
    expect(webFed.length).toBeGreaterThan(5);
    for (const f of webFed) {
      expect(f.provenance[0].ref).toMatch(/^https:\/\/fixture\.example/);
      expect(f.confidence).toBeGreaterThan(0);
      expect(f.confidence).toBeLessThanOrEqual(0.6); // web class stays below registry class
    }
  });

  it("raises DataConfidence materially over registry-only data", () => {
    expect(enriched.dataConfidence).toBeGreaterThan(registryOnly.dataConfidence + 0.1);
  });

  it("lifts a well-documented company across the D1 floor into ranked", () => {
    expect(enriched.dataConfidence).toBeGreaterThanOrEqual(0.35);
    expect(enriched.dimensions.every((d) => !d.lowCoverage)).toBe(true);
    expect(enriched.status).toBe("ranked");
    expect(registryOnly.status).toBe("enrich");
  });

  it("marks self-published claims with verification warns (P4)", () => {
    const flagIds = enriched.flags.map((f) => f.id);
    expect(flagIds).toContain("warn.so.leadership_uncorroborated");
    expect(flagIds).toContain("warn.so.cert_uncorroborated");
  });

  it("corroboration on the company site raises officer-factor confidence", () => {
    const withCorr = enriched.factors.find((f) => f.signalId === "cp.owner_age")!;
    const withoutCorr = registryOnly.factors.find((f) => f.signalId === "cp.owner_age")!;
    expect(withCorr.confidence).toBeGreaterThan(withoutCorr.confidence);
  });
});

describe("filed-ratio scoring factors (INPI/BCE depth)", () => {
  function frCompany(): NormalizedCompany {
    const frProv: Provenance = {
      source: "recherche-entreprises",
      ref: "test://ratios",
      fetchedAt: "2026-06-20T00:00:00Z",
    };
    return {
      registryKey: "FR:000000000",
      country: "FR",
      name: { value: "Fixture Mécanique SARL", prov: frProv },
      status: { value: "active", prov: frProv },
      industry: { value: { code: "25.62Z", system: "NAF" }, prov: frProv },
      incorporated: { value: "1995-01-01", prov: frProv },
      employees: { value: { min: 20, max: 49 }, prov: frProv },
      officers: {
        list: [{ name: "Jean Fixture", role: "Gérant", birthYear: 1962, active: true }],
        prov: frProv,
      },
      financials: {
        years: [
          {
            year: 2024,
            currency: "EUR",
            revenue: 8_000_000,
            netIncome: 700_000,
            equityRatioPct: 42,
            bfrPctRevenue: 12,
            receivableDays: 48,
            cafPctRevenue: 11,
          },
        ],
        prov: frProv,
      },
    };
  }

  const result = computeDealScore(frCompany(), { ...buyBox, countries: ["FR"], naceCodes: ["25.6"], keywords: ["mécanique"] }, AS_OF);
  const byId = new Map(result.factors.map((f) => [f.signalId, f]));

  it("computes cash conversion from the filed CAF/CA ratio", () => {
    const f = byId.get("aq.fin.cash_conversion")!;
    expect(f).toBeDefined();
    expect(f.score).toBeGreaterThanOrEqual(80); // CAF 11% of revenue is strong
    expect(f.reason).toMatch(/CAF/i);
  });

  it("computes working-capital intensity from the filed BFR ratio", () => {
    const f = byId.get("aq.fin.working_capital")!;
    expect(f).toBeDefined();
    expect(f.score).toBeGreaterThan(60); // BFR 12% of revenue is moderate
  });

  it("falls back to the filed equity ratio for leverage when no balance sheet is present", () => {
    const f = byId.get("aq.fin.leverage_liabilities")!;
    expect(f).toBeDefined();
    expect(f.value).toBe("42.0%");
    expect(f.reason).toMatch(/filed ratio dataset/);
  });

  it("still refuses to compute ratio factors without the filed data", () => {
    const bare = frCompany();
    bare.financials!.years[0] = { year: 2024, currency: "EUR", revenue: 8_000_000, netIncome: 700_000 };
    const r = computeDealScore(bare, { ...buyBox, countries: ["FR"], naceCodes: ["25.6"] }, AS_OF);
    const ids = new Set(r.factors.map((f) => f.signalId));
    expect(ids.has("aq.fin.cash_conversion")).toBe(false);
    expect(ids.has("aq.fin.working_capital")).toBe(false);
    expect(ids.has("aq.fin.leverage_liabilities")).toBe(false);
  });
});
