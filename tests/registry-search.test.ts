import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchRegistryCompany, searchRegistriesByName } from "@/connectors/registry-search";
import { resetBudgetForTests, takeBudget } from "@/connectors/de-handelsregister/budget";

/**
 * R-08b registry research lookups: name-search result mapping and the
 * fetch-by-key ingest path. SYNTHETIC fixtures mirroring the real API
 * shapes — fetch is stubbed, tests never hit a live registry. The German
 * portal is never fetched here: its typed budget-exhausted result is
 * exercised by exhausting the rolling-hour budget up front.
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
  stiftelsesdato: "1998-04-01",
};

const BRREG_ENHET_2 = {
  ...BRREG_ENHET,
  organisasjonsnummer: "922222222",
  navn: "Fixture Rør Vest AS",
  forretningsadresse: { adresse: ["Vestre gate 2"], postnummer: "5003", poststed: "Bergen" },
};

const FR_RESULT = {
  siren: "552100554",
  nom_complet: "FIXTURE ROR FRANCE",
  etat_administratif: "A",
  activite_principale: "43.22A",
  siege: { adresse: "1 RUE DE TEST", code_postal: "69001", libelle_commune: "LYON" },
};

const CVR_RESULT = {
  vat: 12345678,
  name: "Fixture Rør ApS",
  address: "Testgade 3",
  zipcode: "5000",
  city: "Odense",
  industrycode: 432200,
  industrydesc: "VVS-installation",
  startdate: "1/1 - 2001",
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
    for (const route of routes) {
      const res = route(u);
      if (res) return res;
    }
    throw new Error(`unexpected fetch in test: ${u}`);
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

const defaultRoutes: FetchRoute[] = [
  (u) =>
    u.startsWith("https://data.brreg.no/enhetsregisteret/api/enheter?")
      ? jsonResponse(200, { _embedded: { enheter: [BRREG_ENHET] } })
      : undefined,
  (u) =>
    u.startsWith("https://data.brreg.no/enhetsregisteret/api/enheter/")
      ? jsonResponse(200, BRREG_ENHET)
      : undefined,
  (u) =>
    u.startsWith("https://recherche-entreprises.api.gouv.fr/search")
      ? jsonResponse(200, { results: [FR_RESULT] })
      : undefined,
  (u) => (u.startsWith("https://cvrapi.dk/api") ? jsonResponse(200, CVR_RESULT) : undefined),
  (u) =>
    u.startsWith("https://api.gleif.org/api/v1/lei-records?")
      ? jsonResponse(200, { data: [GLEIF_RECORD] })
      : undefined,
  (u) =>
    u.startsWith("https://api.gleif.org/api/v1/lei-records/")
      ? jsonResponse(200, { data: GLEIF_RECORD })
      : undefined,
];

function exhaustPortalBudget(): void {
  resetBudgetForTests();
  takeBudget(40);
}

beforeEach(() => {
  // politeFetch keeps a process-global response cache + host throttle —
  // clear both so each test sees its own stubbed responses without delays.
  const g = globalThis as unknown as {
    __dsHttpCache?: Map<string, unknown>;
    __dsHostLast?: Map<string, number>;
  };
  g.__dsHttpCache?.clear();
  g.__dsHostLast?.clear();
  resetBudgetForTests();
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetBudgetForTests();
});

// -------------------------------------------------------------- name search

describe("searchRegistriesByName (fixtures, fetch stubbed)", () => {
  it("maps every source's API shape into candidates with provenance refs", async () => {
    exhaustPortalBudget(); // DE reports its typed budget result, no fetch
    const fetchFn = stubFetch(...defaultRoutes);
    const res = await searchRegistriesByName({ name: "Fixture Rør" });

    const no = res.candidates.find((c) => c.registryKey === "NO:911111111");
    expect(no).toMatchObject({
      source: "brreg",
      name: "Fixture Rør AS",
      country: "NO",
      city: "Trondheim",
      postalCode: "7010",
      status: "active",
      industry: "VVS-arbeid",
    });
    expect(no?.sourceRef).toContain("data.brreg.no");
    expect(no?.fetchedAt).toBeTruthy();
    expect(no?.registryUrl).toContain("911111111");

    expect(res.candidates.find((c) => c.registryKey === "FR:552100554")).toMatchObject({
      source: "recherche-entreprises",
      name: "FIXTURE ROR FRANCE",
      country: "FR",
      city: "LYON",
    });
    expect(res.candidates.find((c) => c.registryKey === "DK:12345678")).toMatchObject({
      source: "cvrapi",
      name: "Fixture Rør ApS",
      country: "DK",
      city: "Odense",
    });
    expect(res.candidates.find((c) => c.registryKey === "LEI:529900TESTFIXTURE0001")).toMatchObject({
      source: "gleif",
      name: "Fixture Rohr GmbH",
      country: "DE",
      legalForm: "GmbH (DE)",
    });

    // German portal: typed "budget exhausted, try later" — never an exception,
    // never a fetch.
    const de = res.sources.find((s) => s.source === "de-handelsregister");
    expect(de).toMatchObject({ ok: false, reason: "budget_exhausted" });
    expect(de && !de.ok ? de.detail : "").toContain("try again later");
    const portalCalls = fetchFn.mock.calls.filter((c) => String(c[0]).includes("handelsregister"));
    expect(portalCalls).toHaveLength(0);
  });

  it("restricts to the requested countries and reports skipped sources", async () => {
    const fetchFn = stubFetch(...defaultRoutes);
    const res = await searchRegistriesByName({ name: "Fixture Rør NO-only", countries: ["NO"] });

    expect(res.candidates.map((c) => c.registryKey)).toEqual(["NO:911111111"]);
    for (const skipped of ["recherche-entreprises", "cvrapi", "de-handelsregister"] as const) {
      expect(res.sources.find((s) => s.source === skipped)).toMatchObject({
        ok: false,
        reason: "not_searched",
      });
    }
    // GLEIF is searched globally but filtered client-side (record is DE).
    expect(res.sources.find((s) => s.source === "gleif")).toMatchObject({ ok: true, count: 0 });
    const hosts = fetchFn.mock.calls.map((c) => new URL(String(c[0])).hostname);
    expect(hosts).not.toContain("recherche-entreprises.api.gouv.fr");
    expect(hosts).not.toContain("cvrapi.dk");
  });

  it("isolates a failing source instead of failing the whole search", async () => {
    exhaustPortalBudget();
    stubFetch(
      (u) =>
        u.startsWith("https://data.brreg.no/") ? jsonResponse(500, { error: "boom" }) : undefined,
      ...defaultRoutes.slice(2),
    );
    const res = await searchRegistriesByName({ name: "Fixture failure case" });
    expect(res.sources.find((s) => s.source === "brreg")).toMatchObject({ ok: false, reason: "error" });
    expect(res.candidates.some((c) => c.source === "recherche-entreprises")).toBe(true);
    expect(res.candidates.some((c) => c.source === "cvrapi")).toBe(true);
  });

  it("returns empty candidates when no registry matches — never fabricates", async () => {
    exhaustPortalBudget();
    stubFetch(
      (u) =>
        u.startsWith("https://data.brreg.no/")
          ? jsonResponse(200, { _embedded: { enheter: [] } })
          : undefined,
      (u) =>
        u.startsWith("https://recherche-entreprises.api.gouv.fr/")
          ? jsonResponse(200, { results: [] })
          : undefined,
      (u) =>
        u.startsWith("https://cvrapi.dk/")
          ? jsonResponse(200, { error: "NOT_FOUND" })
          : undefined,
      (u) => (u.startsWith("https://api.gleif.org/") ? jsonResponse(200, { data: [] }) : undefined),
    );
    const res = await searchRegistriesByName({ name: "No Such Company Anywhere" });
    expect(res.candidates).toEqual([]);
    for (const s of res.sources.filter((s) => s.source !== "de-handelsregister")) {
      expect(s).toMatchObject({ ok: true, count: 0 });
    }
  });

  it("ranks exact name matches first and issuing registries before GLEIF", async () => {
    exhaustPortalBudget();
    const gleifTwin = {
      ...GLEIF_RECORD,
      attributes: {
        ...GLEIF_RECORD.attributes,
        entity: {
          ...GLEIF_RECORD.attributes.entity,
          legalName: { name: "Fixture Rør AS" },
          legalAddress: { ...GLEIF_RECORD.attributes.entity.legalAddress, country: "NO" },
        },
      },
    };
    stubFetch(
      (u) =>
        u.startsWith("https://data.brreg.no/enhetsregisteret/api/enheter?")
          ? jsonResponse(200, { _embedded: { enheter: [BRREG_ENHET_2, BRREG_ENHET] } })
          : undefined,
      (u) =>
        u.startsWith("https://recherche-entreprises.api.gouv.fr/")
          ? jsonResponse(200, { results: [] })
          : undefined,
      (u) => (u.startsWith("https://cvrapi.dk/") ? jsonResponse(200, { error: "NOT_FOUND" }) : undefined),
      (u) =>
        u.startsWith("https://api.gleif.org/") ? jsonResponse(200, { data: [gleifTwin] }) : undefined,
    );
    const res = await searchRegistriesByName({ name: "Fixture Rør AS" });
    const keys = res.candidates.map((c) => c.registryKey);
    // Exact matches first; the issuing register beats the GLEIF twin; the
    // prefix match ("… Vest AS") comes after both.
    expect(keys).toEqual(["NO:911111111", "LEI:529900TESTFIXTURE0001", "NO:922222222"]);
  });
});

// ------------------------------------------------------------ fetch by key

describe("fetchRegistryCompany (fixtures, fetch stubbed)", () => {
  it("fetches a brreg company by key with per-field provenance", async () => {
    stubFetch(...defaultRoutes);
    const res = await fetchRegistryCompany("brreg", "NO:911111111");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.company.registryKey).toBe("NO:911111111");
    expect(res.company.name.value).toBe("Fixture Rør AS");
    expect(res.company.name.prov.source).toBe("brreg");
    expect(res.company.name.prov.ref).toContain("data.brreg.no");
    expect(res.company.employees?.value.count).toBe(24);
  });

  it("fetches a GLEIF record by LEI", async () => {
    stubFetch(...defaultRoutes);
    const res = await fetchRegistryCompany("gleif", "LEI:529900TESTFIXTURE0001");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.company.country).toBe("DE");
    expect(res.company.lei?.value).toBe("529900TESTFIXTURE0001");
  });

  it("returns typed not_found on a registry miss", async () => {
    stubFetch((u) =>
      u.startsWith("https://data.brreg.no/enhetsregisteret/api/enheter/")
        ? jsonResponse(404, {})
        : undefined,
    );
    const res = await fetchRegistryCompany("brreg", "NO:999999999");
    expect(res).toMatchObject({ ok: false, reason: "not_found" });
  });

  it("refuses an identity mismatch instead of ingesting the wrong company", async () => {
    stubFetch(...defaultRoutes); // fixture answers 911111111 for any orgnr path
    const res = await fetchRegistryCompany("brreg", "NO:888888888");
    expect(res).toMatchObject({ ok: false, reason: "not_found" });
    if (!res.ok) expect(res.detail).toContain("expected NO:888888888");
  });

  it("rejects a key that does not belong to the source", async () => {
    const res = await fetchRegistryCompany("brreg", "FR:552100554");
    expect(res).toMatchObject({ ok: false, reason: "error" });
  });

  it("reports the German portal budget as typed budget_exhausted without fetching", async () => {
    exhaustPortalBudget();
    const fetchFn = stubFetch();
    const res = await fetchRegistryCompany("de-handelsregister", "DE:R3306:HRB45250");
    expect(res).toMatchObject({ ok: false, reason: "budget_exhausted" });
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
