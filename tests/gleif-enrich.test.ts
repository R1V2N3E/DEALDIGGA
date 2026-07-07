import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findGleifByRegistryId, gleifConnector } from "@/connectors/gleif";
import type { NormalizedCompany, Provenance } from "@/lib/types";

/**
 * GLEIF LEI discovery for nationally-keyed records (agent-ingest fix): a
 * company ingested from brreg/recherche-entreprises/cvrapi carries no LEI, so
 * the connector's enrich must resolve the national registry id to an LEI
 * before fetching ownership relationships. SYNTHETIC fixtures mirroring the
 * real API shapes — fetch is stubbed, tests never hit the live API.
 */

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** GLEIF stores brreg orgnrs space-grouped ("922 222 222"). */
const GLEIF_HIT = {
  id: "529900FIXTURENO000001",
  attributes: {
    lei: "529900FIXTURENO000001",
    entity: {
      legalName: { name: "FIXTURE INGEST AS" },
      legalAddress: { addressLines: ["Vestre gate 2"], city: "Bergen", country: "NO", postalCode: "5003" },
      registeredAs: "922 222 222",
      status: "ACTIVE",
    },
  },
};

/** Lapsed twin with the same registeredAs — ACTIVE must win. */
const GLEIF_HIT_LAPSED = {
  ...GLEIF_HIT,
  id: "529900FIXTURENO000002",
  attributes: {
    ...GLEIF_HIT.attributes,
    lei: "529900FIXTURENO000002",
    entity: { ...GLEIF_HIT.attributes.entity, status: "INACTIVE" },
  },
};

/** Different company that the fulltext search may also return. */
const GLEIF_MISS = {
  id: "529900OTHERCO00000003",
  attributes: {
    lei: "529900OTHERCO00000003",
    entity: {
      legalName: { name: "OTHER COMPANY AS" },
      legalAddress: { city: "Oslo", country: "NO" },
      registeredAs: "911 111 111",
      status: "ACTIVE",
    },
  },
};

type FetchRoute = (url: string) => Response | undefined;

function stubFetch(...routes: FetchRoute[]): ReturnType<typeof vi.fn> {
  const fn = vi.fn(async (url: URL | RequestInfo) => {
    const u = String(url);
    for (const route of routes) {
      const res = route(u);
      if (res) return res;
    }
    throw new Error(`unexpected fetch in test: ${u}`);
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

const prov: Provenance = { source: "brreg", ref: "test://fixture", fetchedAt: "2026-07-07T00:00:00Z" };

/** Nationally-keyed record as persisted from a brreg agent ingest (no LEI). */
const nationalRecord: NormalizedCompany = {
  registryKey: "NO:922222222",
  country: "NO",
  name: { value: "Fixture Ingest AS", prov },
  registryId: { value: "922222222", prov },
};

beforeEach(() => {
  // politeFetch keeps a process-global response cache + host throttle —
  // clear both so each test sees its own stubbed responses without delays.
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

describe("findGleifByRegistryId", () => {
  it("resolves a spaced registeredAs to the ACTIVE LEI via digit comparison", async () => {
    const fetchFn = stubFetch((u) =>
      u.startsWith("https://api.gleif.org/api/v1/lei-records?")
        ? jsonResponse(200, { data: [GLEIF_MISS, GLEIF_HIT_LAPSED, GLEIF_HIT] })
        : undefined,
    );
    const found = await findGleifByRegistryId("NO", "922222222");
    expect(found?.lei?.value).toBe("529900FIXTURENO000001");
    expect(found?.registryKey).toBe("LEI:529900FIXTURENO000001");
    const url = String(fetchFn.mock.calls[0][0]);
    expect(url).toContain("filter%5Bfulltext%5D=922222222");
    expect(url).toContain("filter%5Bentity.legalAddress.country%5D=NO");
  });

  it("refuses non-numeric register designations without fetching (DE 'HRB 12345' is court-ambiguous)", async () => {
    const fetchFn = stubFetch();
    expect(await findGleifByRegistryId("DE", "HRB 12345")).toBeNull();
    expect(await findGleifByRegistryId("NO", undefined)).toBeNull();
    expect(await findGleifByRegistryId("NO", "12345")).toBeNull(); // too short
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("returns null when no hit's registeredAs matches the id", async () => {
    stubFetch((u) =>
      u.startsWith("https://api.gleif.org/api/v1/lei-records?")
        ? jsonResponse(200, { data: [GLEIF_MISS] })
        : undefined,
    );
    expect(await findGleifByRegistryId("NO", "922222222")).toBeNull();
  });
});

describe("gleifConnector.enrich on nationally-keyed records", () => {
  it("discovers the LEI and attaches it plus the ownership signal", async () => {
    stubFetch(
      (u) =>
        u.startsWith("https://api.gleif.org/api/v1/lei-records?")
          ? jsonResponse(200, { data: [GLEIF_HIT] })
          : undefined,
      (u) =>
        u.includes("/direct-parent-reporting-exception")
          ? jsonResponse(200, { data: { attributes: { reason: "NATURAL_PERSONS" } } })
          : undefined,
    );
    const patch = await gleifConnector.enrich!(nationalRecord);
    expect(patch.lei?.value).toBe("529900FIXTURENO000001");
    expect(patch.lei?.prov.source).toBe("gleif");
    expect(patch.ownership?.value).toMatchObject({ inGroup: false, ownedByNaturalPersons: true });
  });

  it("returns the discovered LEI alone when no relationship records exist", async () => {
    stubFetch(
      (u) =>
        u.startsWith("https://api.gleif.org/api/v1/lei-records?")
          ? jsonResponse(200, { data: [GLEIF_HIT] })
          : undefined,
      (u) => (u.includes("/direct-parent-reporting-exception") ? jsonResponse(404, {}) : undefined),
      (u) => (u.includes("/direct-parent") ? jsonResponse(404, {}) : undefined),
    );
    const patch = await gleifConnector.enrich!(nationalRecord);
    expect(patch.lei?.value).toBe("529900FIXTURENO000001");
    expect(patch.ownership).toBeUndefined();
  });

  it("returns an empty patch when the id cannot be resolved to an LEI", async () => {
    stubFetch((u) =>
      u.startsWith("https://api.gleif.org/api/v1/lei-records?")
        ? jsonResponse(200, { data: [] })
        : undefined,
    );
    const patch = await gleifConnector.enrich!(nationalRecord);
    expect(patch).toEqual({});
  });
});
