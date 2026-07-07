import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { discoverCompanies } from "@/connectors/discovery";
import { discoverBrregCompanies } from "@/connectors/brreg";
import { discoverFranceCompanies } from "@/connectors/france";

/**
 * R-11 criteria-based live discovery: per-source argument mapping, honest
 * skip reporting (capability + DE budget policy), warnings and dedup.
 * SYNTHETIC fixtures mirroring the real API shapes — fetch is stubbed,
 * tests never hit a live registry, and the German portal is never fetched.
 */

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const BRREG_ENHET = {
  organisasjonsnummer: "911111111",
  navn: "Fixture Rør AS",
  organisasjonsform: { kode: "AS", beskrivelse: "Aksjeselskap" },
  naeringskode1: { kode: "43.22", beskrivelse: "VVS-arbeid" },
  harRegistrertAntallAnsatte: true,
  antallAnsatte: 24,
  forretningsadresse: {
    adresse: ["Testveien 1"],
    postnummer: "7010",
    poststed: "Trondheim",
  },
};

const FR_RESULT = {
  siren: "552100554",
  nom_complet: "FIXTURE ROR FRANCE",
  etat_administratif: "A",
  activite_principale: "43.22A",
  siege: { adresse: "1 RUE DE TEST", code_postal: "69001", libelle_commune: "LYON" },
};

const GLEIF_RECORD = {
  id: "529900TESTFIXTURE0001",
  attributes: {
    lei: "529900TESTFIXTURE0001",
    entity: {
      legalName: { name: "Fixture Rohr GmbH" },
      legalAddress: { addressLines: ["Teststr. 9"], city: "Berlin", country: "DE", postalCode: "10115" },
      registeredAs: "HRB 12345",
      legalForm: { id: "2HBR" },
      status: "ACTIVE",
    },
  },
};

type FetchRoute = (url: string) => Response | undefined;

function stubFetch(...routes: FetchRoute[]): ReturnType<typeof vi.fn> {
  const fn = vi.fn(async (url: URL | RequestInfo) => {
    const u = String(url);
    if (u.includes("handelsregister.de")) {
      throw new Error(`the register portal must never be fetched in tests: ${u}`);
    }
    if (u.includes("cvrapi.dk")) {
      throw new Error(`cvrapi has no faceted discovery and must never be fetched here: ${u}`);
    }
    for (const route of routes) {
      const res = route(u);
      if (res) return res;
    }
    throw new Error(`unexpected fetch in test: ${u}`);
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

const brregRoute: FetchRoute = (u) =>
  u.startsWith("https://data.brreg.no/enhetsregisteret/api/enheter?")
    ? jsonResponse(200, {
        _embedded: { enheter: [BRREG_ENHET] },
        page: { totalElements: 1234 },
      })
    : undefined;

const franceRoute: FetchRoute = (u) =>
  u.startsWith("https://recherche-entreprises.api.gouv.fr/search")
    ? jsonResponse(200, { results: [FR_RESULT], total_results: 220 })
    : undefined;

const gleifRoute: FetchRoute = (u) =>
  u.startsWith("https://api.gleif.org/api/v1/lei-records?")
    ? jsonResponse(200, { data: [GLEIF_RECORD], meta: { pagination: { total: 9000 } } })
    : undefined;

beforeEach(() => {
  const g = globalThis as unknown as {
    __dsHttpCache?: Map<string, unknown>;
    __dsHostLast?: Map<string, number>;
  };
  g.__dsHttpCache?.clear();
  g.__dsHostLast?.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// ----------------------------------------------------- per-source arg mapping

describe("connector discovery arg mapping (fetch stubbed)", () => {
  it("brreg: NACE prefixes, kommunenummer and headcount map to documented params", async () => {
    const fetchFn = stubFetch(brregRoute);
    const res = await discoverBrregCompanies({
      naceCodes: ["43", "43.22"],
      kommunenummer: ["5001"],
      employeesMin: 5,
      employeesMax: 49,
      limit: 5,
    });
    const url = new URL(String(fetchFn.mock.calls[0][0]));
    expect(url.searchParams.get("naeringskode")).toBe("43,43.22");
    expect(url.searchParams.get("kommunenummer")).toBe("5001");
    expect(url.searchParams.get("fraAntallAnsatte")).toBe("5");
    expect(url.searchParams.get("tilAntallAnsatte")).toBe("49");
    expect(url.searchParams.get("size")).toBe("5");
    expect(url.searchParams.get("konkurs")).toBe("false");
    expect(res.total).toBe(1234);
    expect(res.warnings).toEqual([]);
    expect(res.companies[0].registryKey).toBe("NO:911111111");
  });

  it("brreg: widens headcount bounds the API cannot express and says so", async () => {
    const fetchFn = stubFetch(brregRoute);
    const res = await discoverBrregCompanies({ employeesMin: 3, employeesMax: 2 });
    const url = new URL(String(fetchFn.mock.calls[0][0]));
    expect(url.searchParams.get("fraAntallAnsatte")).toBe("1");
    expect(url.searchParams.get("tilAntallAnsatte")).toBe("4");
    expect(res.warnings.some((w) => w.includes("widened 3 to 1"))).toBe(true);
    expect(res.warnings.some((w) => w.includes("widened 2 to 4"))).toBe(true);
  });

  it("recherche-entreprises: NAF prefixes expand to exact codes; headcount maps to INSEE tranches", async () => {
    const fetchFn = stubFetch(franceRoute);
    const res = await discoverFranceCompanies({
      naceCodes: ["43.22"],
      departments: ["69"],
      employeesMin: 10,
      employeesMax: 49,
      limit: 5,
    });
    const url = new URL(String(fetchFn.mock.calls[0][0]));
    const naf = url.searchParams.get("activite_principale") ?? "";
    // Prefix expansion: exact NAF codes only, all under the requested prefix.
    expect(naf.length).toBeGreaterThan(0);
    for (const code of naf.split(",")) expect(code.startsWith("43.22")).toBe(true);
    expect(url.searchParams.get("departement")).toBe("69");
    expect(url.searchParams.get("tranche_effectif_salarie")).toBe("11,12");
    expect(url.searchParams.get("etat_administratif")).toBe("A");
    expect(res.total).toBe(220);
    expect(res.companies[0].registryKey).toBe("FR:552100554");
  });

  it("recherche-entreprises: an unknown NAF prefix returns empty with a warning, no fetch", async () => {
    const fetchFn = stubFetch(franceRoute);
    const res = await discoverFranceCompanies({ naceCodes: ["99.99"] });
    expect(res.companies).toEqual([]);
    expect(res.total).toBe(0);
    expect(res.warnings.some((w) => w.includes("99.99"))).toBe(true);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------- aggregator

describe("discoverCompanies aggregator (fetch stubbed)", () => {
  it("routes criteria to the capable sources and always skips cvrapi + the German portal with reasons", async () => {
    const fetchFn = stubFetch(brregRoute, franceRoute);
    const res = await discoverCompanies({
      naceCodes: ["43"],
      employeesMin: 5,
      employeesMax: 49,
      limitPerSource: 5,
    });

    // Faceted sources searched with honest totals.
    expect(res.sources.find((s) => s.source === "brreg")).toMatchObject({
      ok: true,
      count: 1,
      total: 1234,
    });
    expect(res.sources.find((s) => s.source === "recherche-entreprises")).toMatchObject({
      ok: true,
      count: 1,
      total: 220,
    });

    // GLEIF: industry/size facets do not exist on LEI records → typed skip.
    const gleif = res.sources.find((s) => s.source === "gleif");
    expect(gleif).toMatchObject({ ok: false, reason: "unsupported" });
    expect(gleif && !gleif.ok ? gleif.detail : "").toContain("industry");

    // cvrapi: capability skip. German portal: capability + budget policy skip.
    const cvr = res.sources.find((s) => s.source === "cvrapi");
    expect(cvr).toMatchObject({ ok: false, reason: "unsupported" });
    expect(cvr && !cvr.ok ? cvr.detail : "").toContain("registry_search");
    const de = res.sources.find((s) => s.source === "de-handelsregister");
    expect(de).toMatchObject({ ok: false, reason: "unsupported" });
    expect(de && !de.ok ? de.detail : "").toContain("40/h");

    // Nothing was fetched from GLEIF, cvrapi or the German portal.
    const hosts = fetchFn.mock.calls.map((c) => new URL(String(c[0])).hostname);
    expect(hosts).not.toContain("api.gleif.org");
    expect(hosts).not.toContain("cvrapi.dk");
    expect(hosts.some((h) => h.includes("handelsregister"))).toBe(false);

    // Candidates carry identity + size hint from the fixture data.
    const keys = res.candidates.map((c) => c.registryKey);
    expect(keys).toContain("NO:911111111");
    expect(keys).toContain("FR:552100554");
    const no = res.candidates.find((c) => c.registryKey === "NO:911111111");
    expect(no).toMatchObject({ source: "brreg", country: "NO", sizeHint: "24 employees" });
  });

  it("region codes route per source: kommunenummer to brreg, département to France, with honest ignore-warnings", async () => {
    const fetchFn = stubFetch(brregRoute, franceRoute);
    // "5001" is a valid Norwegian kommune but NOT a valid French département
    // (3-digit départements exist, so 4 digits fail the FR pattern).
    const res = await discoverCompanies({ region: "5001" });
    const urls = fetchFn.mock.calls.map((c) => String(c[0]));
    const brregUrl = new URL(urls.find((u) => u.includes("brreg"))!);
    expect(brregUrl.searchParams.get("kommunenummer")).toBe("5001");
    const frUrl = new URL(urls.find((u) => u.includes("recherche-entreprises"))!);
    expect(frUrl.searchParams.get("departement")).toBeNull();
    const fr = res.sources.find((s) => s.source === "recherche-entreprises");
    expect(fr && fr.ok ? (fr.warnings ?? []).join(" ") : "").toContain("département");
  });

  it("country filters skip out-of-coverage sources as not_searched", async () => {
    const fetchFn = stubFetch(brregRoute);
    const res = await discoverCompanies({ countries: ["NO"], naceCodes: ["43"] });
    expect(res.sources.find((s) => s.source === "brreg")).toMatchObject({ ok: true });
    for (const source of ["recherche-entreprises", "cvrapi", "de-handelsregister"] as const) {
      expect(res.sources.find((s) => s.source === source)).toMatchObject({
        ok: false,
        reason: "not_searched",
      });
    }
    const hosts = fetchFn.mock.calls.map((c) => new URL(String(c[0])).hostname);
    expect(hosts).toEqual(["data.brreg.no"]);
  });

  it("GLEIF is searched for pure country(+keyword) queries and skipped without a country", async () => {
    const fetchFn = stubFetch(gleifRoute);
    const res = await discoverCompanies({ countries: ["DE"], keyword: "rohr" });
    const gleif = res.sources.find((s) => s.source === "gleif");
    expect(gleif).toMatchObject({ ok: true, count: 1, total: 9000 });
    const url = new URL(String(fetchFn.mock.calls[0][0]));
    expect(url.searchParams.get("filter[entity.legalAddress.country]")).toBe("DE");
    expect(url.searchParams.get("filter[fulltext]")).toBe("rohr");
    expect(url.searchParams.get("filter[entity.category]")).toBe("GENERAL");
    expect(res.candidates.map((c) => c.registryKey)).toEqual(["LEI:529900TESTFIXTURE0001"]);

    // Without any country the worldwide LEI db is not searched — typed skip.
    const res2 = await discoverCompanies({});
    expect(res2.sources.find((s) => s.source === "gleif")).toMatchObject({
      ok: false,
      reason: "not_searched",
    });
  });

  it("isolates a failing source and keeps the others' results", async () => {
    stubFetch(
      (u) => (u.startsWith("https://data.brreg.no/") ? jsonResponse(500, { error: "boom" }) : undefined),
      franceRoute,
    );
    const res = await discoverCompanies({ naceCodes: ["43"] });
    expect(res.sources.find((s) => s.source === "brreg")).toMatchObject({ ok: false, reason: "error" });
    expect(res.candidates.some((c) => c.source === "recherche-entreprises")).toBe(true);
  });

  it("returns empty candidates when the registries match nothing — never fabricates", async () => {
    stubFetch(
      (u) =>
        u.startsWith("https://data.brreg.no/")
          ? jsonResponse(200, { _embedded: { enheter: [] }, page: { totalElements: 0 } })
          : undefined,
      (u) =>
        u.startsWith("https://recherche-entreprises.api.gouv.fr/")
          ? jsonResponse(200, { results: [], total_results: 0 })
          : undefined,
    );
    const res = await discoverCompanies({ naceCodes: ["43"] });
    expect(res.candidates).toEqual([]);
    expect(res.sources.find((s) => s.source === "brreg")).toMatchObject({ ok: true, count: 0, total: 0 });
  });

  it("dedupes candidates by registry key across pages", async () => {
    stubFetch((u) =>
      u.startsWith("https://data.brreg.no/")
        ? jsonResponse(200, {
            _embedded: { enheter: [BRREG_ENHET, BRREG_ENHET] },
            page: { totalElements: 2 },
          })
        : undefined,
    );
    const res = await discoverCompanies({ countries: ["NO"] });
    expect(res.candidates.map((c) => c.registryKey)).toEqual(["NO:911111111"]);
  });
});
