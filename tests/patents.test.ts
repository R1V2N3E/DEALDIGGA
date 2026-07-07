import { beforeAll, describe, expect, it } from "vitest";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import * as schema from "@/db/schema";
import type { DB } from "@/db";
import {
  foldAscii,
  isNameSafeForEntityMatch,
  normalizeCompanyName,
} from "@/lib/entity-match";
import {
  buildSparqlQuery,
  grantedFromKinds,
  matchApplicantRows,
  parseSparqlRows,
  primaryIpcClass,
  PATENT_MATCH_METHOD,
  type ApplicantRow,
} from "@/connectors/patentscan";
import { computeCohortStats, naceDivision } from "@/db/cohort";
import { computeDealScore } from "@/scoring";
import type { BuyBox, NormalizedCompany, Provenance } from "@/lib/types";
import { DEFAULT_DIMENSION_WEIGHTS } from "@/lib/types";

/**
 * P1-06 enrichment wave 2: patent entity matching (EPO LOD), derived
 * market-fragmentation cohorts, and the scoring factors they feed.
 * Synthetic fixtures only — no network, no live registries.
 */

const AS_OF = new Date("2026-07-01");
const prov: Provenance = { source: "brreg", ref: "test://fixture", fetchedAt: "2026-06-20T00:00:00Z" };

// -------------------------------------------------------- entity matching

describe("conservative company-name normalization", () => {
  it("folds diacritics the way patent registers index applicants", () => {
    expect(foldAscii("Lonevåg")).toBe("lonevag");
    expect(foldAscii("Bœuf & Sørensen ß")).toBe("boeuf & sorensen ss");
  });

  it("normalizes across legal forms, punctuation and case", () => {
    expect(normalizeCompanyName("Lonevåg Beslagfabrikk A/S")).toBe("lonevag beslagfabrikk");
    expect(normalizeCompanyName("LONEVAG BESLAGFABRIKK AS")).toBe("lonevag beslagfabrikk");
    expect(normalizeCompanyName("SARL Chauffage Dupont")).toBe("chauffage dupont");
    expect(normalizeCompanyName("Danfoss ApS")).toBe("danfoss");
    expect(normalizeCompanyName("Müller GmbH & Co. KG")).toBe("muller");
  });

  it("never strips a name down to nothing", () => {
    expect(normalizeCompanyName("AS")).toBe("as");
    expect(normalizeCompanyName("SAS SAS")).toBe("sas");
  });

  it("refuses generic or too-short names for matching", () => {
    expect(isNameSafeForEntityMatch(normalizeCompanyName("Bygg AS"))).toBe(false); // 4 chars
    expect(isNameSafeForEntityMatch(normalizeCompanyName("AS"))).toBe(false); // legal form only
    expect(isNameSafeForEntityMatch("")).toBe(false);
    expect(isNameSafeForEntityMatch(normalizeCompanyName("AERON AS"))).toBe(true); // distinctive token
    expect(isNameSafeForEntityMatch(normalizeCompanyName("Lonevåg Beslagfabrikk A/S"))).toBe(true);
  });
});

// -------------------------------------------------------- SPARQL parse + match

/** Shape returned by the EPO LOD endpoint for the grouped applicant query. */
const SPARQL_FIXTURE = {
  head: { vars: ["appNum", "fn", "country", "filed", "pubn", "kinds", "title", "ipcs"] },
  results: {
    bindings: [
      {
        appNum: { type: "literal", value: "05825319" },
        fn: { type: "literal", value: "Lonevag Beslagfabrikk A/S" },
        country: { type: "literal", value: "NO" },
        filed: { type: "literal", datatype: "http://www.w3.org/2001/XMLSchema#date", value: "2005-12-22" },
        pubn: { type: "literal", value: "1831493" },
        kinds: {
          type: "literal",
          value:
            "http://data.epo.org/linked-data/def/patent/publicationKind_A1,http://data.epo.org/linked-data/def/patent/publicationKind_B1",
        },
        title: { type: "literal", "xml:lang": "en", value: "Device for securing a garage door" },
        ipcs: {
          type: "literal",
          value:
            "http://data.epo.org/linked-data/def/ipc/E05D,http://data.epo.org/linked-data/def/ipc/E05D13-00",
        },
      },
      {
        appNum: { type: "literal", value: "09010088" },
        fn: { type: "literal", value: "Lonevag Beslagfabrikk A/S" },
        country: { type: "literal", value: "NO" },
        filed: { type: "literal", datatype: "http://www.w3.org/2001/XMLSchema#date", value: "2009-08-05" },
        pubn: { type: "literal", value: "2154307" },
        kinds: {
          type: "literal",
          value: "http://data.epo.org/linked-data/def/patent/publicationKind_A3",
        },
        title: { type: "literal", "xml:lang": "en", value: "Hip roof clips" },
        ipcs: { type: "literal", value: "http://data.epo.org/linked-data/def/ipc/E04D1-34" },
      },
      // Same normalized name but WRONG COUNTRY — a German namesake.
      {
        appNum: { type: "literal", value: "99999901" },
        fn: { type: "literal", value: "Lonevag Beslagfabrikk GmbH" },
        country: { type: "literal", value: "DE" },
        pubn: { type: "literal", value: "9999991" },
        kinds: { type: "literal", value: "http://data.epo.org/linked-data/def/patent/publicationKind_A1" },
      },
      // Phrase-matched but DIFFERENT company name (extra distinguishing token).
      {
        appNum: { type: "literal", value: "99999902" },
        fn: { type: "literal", value: "Lonevag Beslagfabrikk Invest AS" },
        country: { type: "literal", value: "NO" },
        pubn: { type: "literal", value: "9999992" },
        kinds: { type: "literal", value: "http://data.epo.org/linked-data/def/patent/publicationKind_A1" },
      },
      // Exact name but NO COUNTRY on the vCard — dropped (prefer unmatched).
      {
        appNum: { type: "literal", value: "99999903" },
        fn: { type: "literal", value: "Lonevag Beslagfabrikk AS" },
        kinds: { type: "literal", value: "http://data.epo.org/linked-data/def/patent/publicationKind_A1" },
      },
    ],
  },
};

describe("EPO LOD response parsing", () => {
  const rows = parseSparqlRows(SPARQL_FIXTURE);

  it("parses one applicant row per binding, skipping incomplete ones", () => {
    expect(rows).toHaveLength(5);
    expect(rows[0]).toMatchObject({
      applicationNumber: "05825319",
      applicantName: "Lonevag Beslagfabrikk A/S",
      applicantCountry: "NO",
      filingDate: "2005-12-22",
      publicationNumber: "1831493",
    });
  });

  it("tolerates malformed payloads without throwing", () => {
    expect(parseSparqlRows(null)).toEqual([]);
    expect(parseSparqlRows({})).toEqual([]);
    expect(parseSparqlRows({ results: { bindings: [{}] } })).toEqual([]);
  });

  it("derives granted from B publication kinds only", () => {
    expect(grantedFromKinds(rows[0].kinds)).toBe(true); // A1 + B1
    expect(grantedFromKinds(rows[1].kinds)).toBe(false); // A3 only
    expect(grantedFromKinds(undefined)).toBe(false);
  });

  it("picks the class-level IPC code", () => {
    expect(primaryIpcClass(rows[0].ipcs)).toBe("E05D");
    expect(primaryIpcClass(rows[1].ipcs)).toBe("E04D1-34");
    expect(primaryIpcClass(undefined)).toBeUndefined();
  });

  it("builds a phrase query against the Lucene text index", () => {
    const q = buildSparqlQuery("lonevag beslagfabrikk");
    expect(q).toContain('text:query (vcard:fn "\\"lonevag beslagfabrikk\\"")');
    expect(q).toContain("GROUP BY ?vc ?fn ?appNum");
  });
});

describe("conservative applicant matching (no false positives)", () => {
  const rows = parseSparqlRows(SPARQL_FIXTURE);

  it("accepts only exact normalized-name + country matches", () => {
    const matched = matchApplicantRows(rows, "Lonevåg Beslagfabrikk AS", "NO");
    expect(matched.map((m) => m.applicationNumber).sort()).toEqual(["05825319", "09010088"]);
    for (const m of matched) {
      expect(m.matchMethod).toBe(PATENT_MATCH_METHOD);
      expect(m.applicantCountry).toBe("NO");
      // The applicant string as registered rides along as match evidence.
      expect(m.applicantName).toBe("Lonevag Beslagfabrikk A/S");
    }
  });

  it("rejects same-name applicants in another country", () => {
    const matched = matchApplicantRows(rows, "Lonevåg Beslagfabrikk AS", "NO");
    expect(matched.some((m) => m.applicationNumber === "99999901")).toBe(false);
  });

  it("rejects names that differ by a distinguishing token", () => {
    const matched = matchApplicantRows(rows, "Lonevåg Beslagfabrikk AS", "NO");
    expect(matched.some((m) => m.applicationNumber === "99999902")).toBe(false);
  });

  it("drops rows without an applicant country rather than guessing", () => {
    const matched = matchApplicantRows(rows, "Lonevåg Beslagfabrikk AS", "NO");
    expect(matched.some((m) => m.applicationNumber === "99999903")).toBe(false);
  });

  it("returns nothing for unsafe (generic) names even when rows would match", () => {
    const generic: ApplicantRow[] = [
      { applicationNumber: "1", applicantName: "Bygg AS", applicantCountry: "NO" },
    ];
    expect(matchApplicantRows(generic, "Bygg AS", "NO")).toEqual([]);
  });

  it("carries publication metadata and grant status into the match", () => {
    const matched = matchApplicantRows(rows, "Lonevåg Beslagfabrikk AS", "NO");
    const garage = matched.find((m) => m.applicationNumber === "05825319")!;
    expect(garage.publicationNumber).toBe("EP 1831493");
    expect(garage.granted).toBe(true);
    expect(garage.title).toBe("Device for securing a garage door");
    expect(garage.ipcClass).toBe("E05D");
    const roof = matched.find((m) => m.applicationNumber === "09010088")!;
    expect(roof.granted).toBe(false);
  });
});

// -------------------------------------------------------- FR website discovery

describe("ADEME RGE website cleaning (FR discovery)", () => {
  it("accepts real company domains in the shapes the dataset uses", async () => {
    const { cleanRgeWebsite } = await import("@/connectors/france");
    expect(cleanRgeWebsite("http://www.cpc16.fr")).toBe("http://www.cpc16.fr");
    expect(cleanRgeWebsite("https://e2s.fr")).toBe("https://e2s.fr");
    expect(cleanRgeWebsite("m-energies.fr")).toBe("m-energies.fr");
  });

  it("rejects directory/certifier profile pages and social profiles", async () => {
    const { cleanRgeWebsite } = await import("@/connectors/france");
    expect(cleanRgeWebsite("https://www.qualit-enr.org/entreprises/point-clim")).toBeUndefined();
    expect(cleanRgeWebsite("https://www.facebook.com/chauffagiste.dupont")).toBeUndefined();
    expect(cleanRgeWebsite("https://fr.linkedin.com/company/eimi")).toBeUndefined();
    expect(cleanRgeWebsite("")).toBeUndefined();
    expect(cleanRgeWebsite("not a url")).toBeUndefined();
    expect(cleanRgeWebsite(undefined)).toBeUndefined();
  });
});

// -------------------------------------------------------- derived cohorts

describe("derived registry cohorts (no external fetch)", () => {
  let db: DB;

  beforeAll(() => {
    const sqlite = new Database(":memory:");
    sqlite.pragma("foreign_keys = ON");
    db = drizzle(sqlite, { schema }) as unknown as DB;
    migrate(db, { migrationsFolder: path.join(__dirname, "..", "drizzle") });

    const base = { firstSeenAt: "2026-06-01T00:00:00Z", lastSyncedAt: "2026-07-01T00:00:00Z" };
    const rows = [];
    // 12 active NO plumbing/HVAC companies (division 43), varying headcount.
    for (let i = 1; i <= 12; i++) {
      rows.push({
        id: i,
        registryKey: `NO:4322${i}`,
        country: "NO",
        name: `Fixture Rør ${i} AS`,
        industryCode: i % 2 ? "43.221" : "43.222",
        status: "active",
        employeesCount: i * 8, // 8..96 — some above the 50-employee SME band
        ...base,
      });
    }
    // Inactive same-division company: must NOT count as a roll-up target.
    rows.push({
      id: 20,
      registryKey: "NO:INACTIVE",
      country: "NO",
      name: "Fixture Konkurs AS",
      industryCode: "43.223",
      status: "inactive",
      employeesCount: 10,
      ...base,
    });
    // Same division, different country: separate cohort.
    rows.push({
      id: 21,
      registryKey: "FR:43X",
      country: "FR",
      name: "Fixture Chauffage SARL",
      industryCode: "43.22A",
      status: "active",
      employeesCount: 9,
      ...base,
    });
    // Different division in NO: not in the cohort.
    rows.push({
      id: 22,
      registryKey: "NO:2562",
      country: "NO",
      name: "Fixture Maskinering AS",
      industryCode: "25.620",
      status: "active",
      employeesCount: 30,
      ...base,
    });
    db.insert(schema.companies).values(rows).run();
  });

  it("extracts NACE divisions across code systems", () => {
    expect(naceDivision("43.221")).toBe("43");
    expect(naceDivision("43.22A")).toBe("43"); // FR NAF
    expect(naceDivision("4322")).toBe("43");
    expect(naceDivision("X99")).toBeUndefined();
    expect(naceDivision(null)).toBeUndefined();
  });

  it("counts active same-division same-country peers only", () => {
    const subject = db.select().from(schema.companies).all().find((c) => c.id === 1)!;
    const stats = computeCohortStats(db, subject)!;
    expect(stats.cohortKey).toBe("NACE 43 × NO");
    expect(stats.observedCount).toBe(12); // not the inactive, FR, or division-25 rows
    expect(stats.smallPeerCount).toBe(6); // headcounts 8..48
    expect(stats.medianEmployees).toBeGreaterThan(0);
    expect(stats.computedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("returns undefined without an industry code", () => {
    const subject = db.select().from(schema.companies).all().find((c) => c.id === 1)!;
    expect(computeCohortStats(db, { ...subject, industryCode: null })).toBeUndefined();
  });
});

// -------------------------------------------------------- scoring factors

function baseCompany(): NormalizedCompany {
  return {
    registryKey: "NO:000000000",
    country: "NO",
    name: { value: "Fixture Maskinering AS", prov },
    status: { value: "active", prov },
    industry: { value: { code: "25.620", system: "NACE", label: "Maskinering" }, prov },
    incorporated: { value: "1998-04-01", prov },
    employees: { value: { count: 45 }, prov },
    officers: {
      list: [{ name: "Ola Nordmann", role: "Daglig leder", roleCode: "DAGL", birthYear: 1961, active: true }],
      prov,
    },
    financials: {
      years: [
        { year: 2024, currency: "NOK", revenue: 95_000_000, netIncome: 9_000_000, equity: 30_000_000, totalAssets: 70_000_000 },
      ],
      prov,
    },
    ownership: { value: { inGroup: false, ownedByNaturalPersons: true }, prov },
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

const epoProv: Provenance = {
  source: "epo-lod",
  ref: "https://data.epo.org/linked-data/query?query=test",
  fetchedAt: "2026-06-25T00:00:00Z",
};

function withPatents(n: number, opts: { granted?: number; newestFiling?: string } = {}): NormalizedCompany {
  const list = Array.from({ length: n }, (_, i) => ({
    applicationNumber: `0500000${i}`,
    publicationNumber: `EP 100000${i}`,
    filingDate: i === 0 ? (opts.newestFiling ?? "2021-03-01") : "2009-05-01",
    granted: i < (opts.granted ?? 0),
    title: `Fixture invention ${i}`,
    ipcClass: "E05D",
    applicantName: "Fixture Maskinering AS",
    applicantCountry: "NO",
    matchMethod: PATENT_MATCH_METHOD,
  }));
  return { ...baseCompany(), patents: { list, prov: epoProv } };
}

describe("so.tech.patent_portfolio factor", () => {
  it("stays unknown when no conclusive scan happened", () => {
    const r = computeDealScore(baseCompany(), buyBox, AS_OF);
    expect(r.factors.some((f) => f.signalId === "so.tech.patent_portfolio")).toBe(false);
  });

  it("scores observed absence at the 20 floor with reduced confidence", () => {
    const nc: NormalizedCompany = { ...baseCompany(), patents: { list: [], prov: epoProv } };
    const r = computeDealScore(nc, buyBox, AS_OF);
    const f = r.factors.find((x) => x.signalId === "so.tech.patent_portfolio")!;
    expect(f.score).toBe(20);
    expect(f.reason).toMatch(/no EP applications/i);
    // Absence via an EP-only source is weaker than presence.
    const present = computeDealScore(withPatents(2), buyBox, AS_OF)
      .factors.find((x) => x.signalId === "so.tech.patent_portfolio")!;
    expect(f.confidence).toBeLessThan(present.confidence);
  });

  it("follows the §5 ladder: 1–2 → 55, 3–5 → 80, >5 recent → 95", () => {
    const score = (nc: NormalizedCompany) =>
      computeDealScore(nc, buyBox, AS_OF).factors.find((x) => x.signalId === "so.tech.patent_portfolio")!;
    expect(score(withPatents(1)).score).toBe(55);
    expect(score(withPatents(4, { granted: 2 })).score).toBe(80);
    expect(score(withPatents(6, { newestFiling: "2023-01-01" })).score).toBe(95);
    // >5 but stale portfolio (newest filing >10y before asOf) stays at 80.
    expect(score(withPatents(6, { newestFiling: "2010-01-01" })).score).toBe(80);
  });

  it("carries evidence: inputs, applicant match, provenance, examples", () => {
    const f = computeDealScore(withPatents(3, { granted: 1 }), buyBox, AS_OF)
      .factors.find((x) => x.signalId === "so.tech.patent_portfolio")!;
    expect(f.inputs.familyCount).toBe(3);
    expect(f.inputs.grantedCount).toBe(1);
    expect(f.inputs.matchMethod).toBe(PATENT_MATCH_METHOD);
    expect(f.provenance[0].source).toBe("epo-lod");
    expect(f.reason).toContain("EP 1000000");
  });

  it("keeps patent_quality not-yet-collected (no citation/legal-status source)", () => {
    const r = computeDealScore(withPatents(6), buyBox, AS_OF);
    expect(r.factors.some((f) => f.signalId === "so.tech.patent_quality")).toBe(false);
  });
});

describe("aq.mkt.fragmentation factor", () => {
  const cohortProv: Provenance = {
    source: "derived",
    ref: "ingested-cohort:NACE 43 × NO",
    fetchedAt: "2026-07-01T00:00:00.000Z",
    method: "deterministic",
  };

  function withCohort(observedCount: number): NormalizedCompany {
    return {
      ...baseCompany(),
      cohort: {
        value: {
          cohortKey: "NACE 43 × NO",
          naceDivision: "43",
          country: "NO",
          observedCount,
          smallPeerCount: Math.min(observedCount, 9),
          medianEmployees: 14,
          computedAt: "2026-07-01",
        },
        prov: cohortProv,
      },
    };
  }

  const factorOf = (nc: NormalizedCompany) =>
    computeDealScore(nc, buyBox, AS_OF).factors.find((x) => x.signalId === "aq.mkt.fragmentation");

  it("stays unknown without a cohort or with a too-small one", () => {
    expect(factorOf(baseCompany())).toBeUndefined();
    expect(factorOf(withCohort(3))).toBeUndefined();
  });

  it("scores observed lower bounds conservatively (never asserts oligopoly)", () => {
    expect(factorOf(withCohort(5))!.score).toBe(35);
    expect(factorOf(withCohort(20))!.score).toBe(55);
    expect(factorOf(withCohort(40))!.score).toBe(65);
    expect(factorOf(withCohort(50))!.score).toBe(70); // §3 rung: 50–200 similar targets
    expect(factorOf(withCohort(500))!.score).toBe(90); // §3 rung: >200
  });

  it("is honest about derived-class confidence (well below registry facts)", () => {
    const f = factorOf(withCohort(40))!;
    expect(f.confidence).toBeLessThanOrEqual(0.5); // derived base 0.5 × deterministic
    expect(f.confidence).toBeGreaterThan(0.3);
    const registryFactor = computeDealScore(baseCompany(), buyBox, AS_OF)
      .factors.find((x) => x.signalId === "aq.legal.structure_cleanliness")!;
    expect(f.confidence).toBeLessThan(registryFactor.confidence);
  });

  it("stores the computation basis as evidence", () => {
    const f = factorOf(withCohort(12))!;
    expect(f.inputs.cohortKey).toBe("NACE 43 × NO");
    expect(f.inputs.observedCount).toBe(12);
    expect(f.inputs.basis).toMatch(/lower bound/i);
    expect(f.provenance[0].source).toBe("derived");
    expect(f.reason).toMatch(/lower bound/i);
  });

  it("raises DataConfidence when the factor lands (aq.mkt no longer empty)", () => {
    const withF = computeDealScore(withCohort(12), buyBox, AS_OF);
    const without = computeDealScore(baseCompany(), buyBox, AS_OF);
    expect(withF.dataConfidence).toBeGreaterThan(without.dataConfidence);
  });

  it("TAM and growth stay uncovered (not derivable from ingested data)", () => {
    const r = computeDealScore(withCohort(12), buyBox, AS_OF);
    expect(r.factors.some((f) => f.signalId === "aq.mkt.size_headroom")).toBe(false);
    expect(r.factors.some((f) => f.signalId === "aq.mkt.growth")).toBe(false);
  });
});
