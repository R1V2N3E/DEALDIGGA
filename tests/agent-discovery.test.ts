import path from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";
import type { DB } from "@/db";
import type { AiClient, AiToolCompletionRequest, AiToolCompletionResult } from "@/ai/types";
import {
  executeConfirmedAction,
  runAgent,
  runAgentToCompletion,
  type AgentEvent,
  type AgentRunFinal,
} from "@/ai/agent";
import type { DiscoveryCriteria, DiscoveryResult } from "@/connectors/discovery";
import type { RegistryCandidate, RegistryFetchResult } from "@/connectors/registry-search";
import type { NormalizedCompany, Provenance } from "@/lib/types";

/**
 * R-11 discovery tools: discover_companies (dedup/new-vs-known flagging,
 * skip reporting, display payload for the LIVE UI treatment), the
 * ingest_companies batch gate, and the deterministic fallback's discovery
 * parse. The discovery aggregator and registry fetch are mocked with
 * synthetic candidates — tests never hit a live registry or LLM; the db,
 * persistence and scoring run for real.
 */

const { discoverCompaniesMock, fetchRegistryCompanyMock, enrichCompanyMock } = vi.hoisted(() => ({
  discoverCompaniesMock: vi.fn<(criteria: DiscoveryCriteria) => Promise<DiscoveryResult>>(),
  fetchRegistryCompanyMock: vi.fn<() => Promise<RegistryFetchResult>>(),
  enrichCompanyMock: vi.fn<() => Promise<{ enriched: string[] }>>(),
}));

vi.mock("@/connectors/discovery", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/connectors/discovery")>();
  return { ...actual, discoverCompanies: discoverCompaniesMock };
});

vi.mock("@/connectors/registry-search", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/connectors/registry-search")>();
  return { ...actual, fetchRegistryCompany: fetchRegistryCompanyMock };
});

// Confirmed batch ingests enrich each record in the same pass — that step is
// live network, so it is mocked here.
vi.mock("@/connectors/sync", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/connectors/sync")>();
  return { ...actual, enrichCompany: enrichCompanyMock };
});

const NOW = new Date("2026-07-07T00:00:00Z");
const prov: Provenance = { source: "brreg", ref: "test://fixture", fetchedAt: "2026-06-20T00:00:00Z" };

let db: DB;
let companyA: number; // already-ingested NO company (with LEI)

function seed(): void {
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  db = drizzle(sqlite, { schema }) as unknown as DB;
  migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });

  db.insert(schema.theses)
    .values({
      name: "Nordic services",
      weightsJson: JSON.stringify({ aq: 0.4, cp: 0.3, so: 0.3 }),
      active: true,
      createdAt: "2026-06-01T00:00:00Z",
      updatedAt: "2026-06-01T00:00:00Z",
    })
    .run();

  companyA = db
    .insert(schema.companies)
    .values({
      registryKey: "NO:911111111",
      country: "NO",
      name: "Golden Rør AS",
      registryId: "911111111",
      lei: "529900GOLDENFIXTURE01",
      city: "Trondheim",
      provJson: JSON.stringify({ name: prov }),
      firstSeenAt: "2026-06-01T00:00:00Z",
      lastSyncedAt: "2026-06-20T00:00:00Z",
    })
    .returning({ id: schema.companies.id })
    .get().id;
}

beforeEach(() => {
  delete process.env.OPENAI_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.DEALDIGGA_AI_PROVIDER;
  delete process.env.DEALDIGGA_AI_SEND_CONFIDENTIAL;
  delete process.env.DEALSCOUT_AI_PROVIDER;
  delete process.env.DEALSCOUT_AI_SEND_CONFIDENTIAL;
  discoverCompaniesMock.mockReset();
  fetchRegistryCompanyMock.mockReset();
  enrichCompanyMock.mockReset();
  enrichCompanyMock.mockResolvedValue({ enriched: ["gleif"] });
  seed();
});

// ------------------------------------------------------- scripted provider

function scriptedClient(turns: AiToolCompletionResult[]): AiClient & { requests: AiToolCompletionRequest[] } {
  const requests: AiToolCompletionRequest[] = [];
  let i = 0;
  return {
    id: "openai",
    label: "Scripted · fake-model",
    live: true,
    requests,
    async complete() {
      throw new Error("scripted client: complete() must not be called by the agent loop");
    },
    async completeWithTools(req) {
      requests.push(structuredClone(req));
      const turn = turns[Math.min(i, turns.length - 1)];
      i += 1;
      return turn;
    },
  };
}

const call = (id: string, name: string, args: Record<string, unknown>) => ({ id, name, arguments: args });
const answerTurn = (text: string): AiToolCompletionResult => ({ text, toolCalls: [], stopReason: "end" });
const toolTurn = (
  ...calls: { id: string; name: string; arguments: Record<string, unknown> }[]
): AiToolCompletionResult => ({ text: null, toolCalls: calls, stopReason: "tool_calls" });

async function collect(gen: AsyncGenerator<AgentEvent, AgentRunFinal>) {
  const events: AgentEvent[] = [];
  let next = await gen.next();
  while (!next.done) {
    events.push(next.value);
    next = await gen.next();
  }
  return { events, final: next.value };
}

// ----------------------------------------------------------------- fixtures

const candidateNew: RegistryCandidate = {
  source: "brreg",
  registryKey: "NO:922222222",
  name: "Fixture Discovery AS",
  country: "NO",
  city: "Bergen",
  status: "active",
  industry: "VVS-arbeid",
  sizeHint: "24 employees",
  registryUrl: "https://virksomhet.brreg.no/nb/oppslag/enheter/922222222",
  sourceRef: "https://data.brreg.no/enhetsregisteret/api/enheter?naeringskode=43",
  fetchedAt: "2026-07-07T00:00:00Z",
};

const candidateKnown: RegistryCandidate = {
  ...candidateNew,
  registryKey: "NO:911111111",
  name: "Golden Rør AS",
  city: "Trondheim",
};

/** GLEIF candidate whose LEI matches companyA's stored LEI (cross-match). */
const candidateLeiTwin: RegistryCandidate = {
  ...candidateNew,
  source: "gleif",
  registryKey: "LEI:529900GOLDENFIXTURE01",
  name: "Golden Roer AS",
  sourceRef: "https://api.gleif.org/api/v1/lei-records?filter[entity.legalAddress.country]=NO",
};

function discoveryResult(candidates: RegistryCandidate[]): DiscoveryResult {
  return {
    candidates,
    sources: [
      { source: "brreg", ok: true, count: candidates.length, total: 1234 },
      {
        source: "recherche-entreprises",
        ok: false,
        reason: "not_searched",
        detail: "country filter excludes France",
      },
      {
        source: "cvrapi",
        ok: false,
        reason: "unsupported",
        detail: "cvrapi.dk is a best-match lookup service without industry/region/size facets",
      },
      {
        source: "gleif",
        ok: false,
        reason: "unsupported",
        detail: "LEI records carry no industry facet — skipped rather than ignoring the filter",
      },
      {
        source: "de-handelsregister",
        ok: false,
        reason: "unsupported",
        detail: "the register portal offers no facets and its 40/h request budget is reserved for record fetches",
      },
    ],
  };
}

const ingestProv: Provenance = {
  source: "brreg",
  ref: "https://data.brreg.no/enhetsregisteret/api/enheter/922222222",
  fetchedAt: "2026-07-07T00:00:00Z",
};

const syntheticFetched: NormalizedCompany = {
  registryKey: "NO:922222222",
  country: "NO",
  name: { value: "Fixture Discovery AS", prov: ingestProv },
  registryId: { value: "922222222", prov: ingestProv },
  status: { value: "active", prov: ingestProv },
  address: { value: { city: "Bergen", postalCode: "5003" }, prov: ingestProv },
  industry: { value: { code: "43.22", system: "NACE", label: "Plumbing" }, prov: ingestProv },
  employees: { value: { count: 24 }, prov: ingestProv },
  registryUrl: "https://virksomhet.brreg.no/nb/oppslag/enheter/922222222",
};

// -------------------------------------------------------- discover_companies

describe("discover_companies tool (live loop, mocked discovery module)", () => {
  it("flags new vs already-ingested candidates and attaches the LIVE display payload", async () => {
    discoverCompaniesMock.mockResolvedValue(
      discoveryResult([candidateNew, candidateKnown, candidateLeiTwin]),
    );
    const client = scriptedClient([
      toolTurn(call("c1", "discover_companies", { countries: ["NO"], nace: ["43"], limit: 10 })),
      answerTurn("Found live candidates."),
    ]);
    const { events, final } = await collect(
      runAgent(db, { question: "find new plumbing companies in Norway", now: NOW }, { client }),
    );

    expect(final.status).toBe("done");
    expect(discoverCompaniesMock).toHaveBeenCalledWith(
      expect.objectContaining({ countries: ["NO"], naceCodes: ["43"], limitPerSource: 10 }),
    );

    // Summary reports counts, new flags and skipped sources.
    const finished = events.find((e) => e.type === "tool_call_finished");
    const summary = finished && "summary" in finished ? finished.summary : "";
    expect(summary).toContain("3 candidates");
    expect(summary).toContain("(1 new)");
    expect(summary).toContain("brreg 3 of 1234");
    expect(summary).toContain("skipped:");

    // Display payload drives the unmistakable LIVE treatment in chat —
    // including the new-vs-known state per candidate (LEI cross-match too).
    const display = finished && "display" in finished ? finished.display : undefined;
    expect(display).toMatchObject({ kind: "registry_candidates", title: "Live registry discovery" });
    if (display?.kind !== "registry_candidates") return;
    const byKey = new Map(display.candidates.map((c) => [c.registryKey, c]));
    expect(byKey.get("NO:922222222")).toMatchObject({ companyId: undefined, sizeHint: "24 employees" });
    expect(byKey.get("NO:911111111")).toMatchObject({ companyId: companyA });
    expect(byKey.get("LEI:529900GOLDENFIXTURE01")).toMatchObject({ companyId: companyA });
    const skipped = display.sources.filter((s) => !s.ok);
    expect(skipped.map((s) => s.source)).toContain("de-handelsregister");
    expect(skipped.find((s) => s.source === "gleif")?.detail).toContain("no industry facet");

    // The model payload carries the same dedup annotation.
    const toolMsg = client.requests[1].messages.find((m) => m.role === "tool");
    const payload = toolMsg && "content" in toolMsg ? String(toolMsg.content) : "";
    expect(payload).toContain(`"alreadyIngestedCompanyId":${companyA}`);
    expect(payload).toContain('"newCandidates":1');

    // Evidence points at the live hits; known ones link their company id.
    const registryRefs = final.evidence.filter((e) => e.kind === "registry");
    expect(registryRefs).toHaveLength(3);
    expect(registryRefs.find((r) => r.registryKey === "NO:911111111")?.companyId).toBe(companyA);
  });

  it("reports empty discovery honestly — empty is empty", async () => {
    discoverCompaniesMock.mockResolvedValue(discoveryResult([]));
    const client = scriptedClient([
      toolTurn(call("c1", "discover_companies", { countries: ["NO"] })),
      answerTurn("Nothing found."),
    ]);
    const { events } = await collect(
      runAgent(db, { question: "find new companies in Norway", now: NOW }, { client }),
    );
    const finished = events.find((e) => e.type === "tool_call_finished");
    expect(finished && "summary" in finished ? finished.summary : "").toContain("0 candidates");
    const display = finished && "display" in finished ? finished.display : undefined;
    expect(display?.kind === "registry_candidates" ? display.candidates : null).toEqual([]);
  });
});

// --------------------------------------------------------- ingest_companies

describe("ingest_companies batch (proposal → confirm → execute)", () => {
  const batchArgs = {
    candidates: [
      { source: "brreg", registryKey: "NO:922222222", name: "Fixture Discovery AS", country: "NO" },
      { source: "brreg", registryKey: "NO:911111111", name: "Golden Rør AS", country: "NO" },
      { source: "brreg", registryKey: "NO:933333333", name: "Fixture Fail AS", country: "NO" },
    ],
  };

  it("proposes one confirmation for the batch, then ingests sequentially with per-candidate honesty", async () => {
    const client = scriptedClient([
      toolTurn(call("c1", "ingest_companies", batchArgs)),
      answerTurn("Proposed the batch."),
    ]);
    const { final } = await collect(runAgent(db, { question: "ingest them", now: NOW }, { client }));

    // ONE proposal, nothing fetched or persisted by the loop itself.
    expect(final.proposals).toHaveLength(1);
    expect(final.proposals[0]).toMatchObject({ tool: "ingest_companies", status: "proposed" });
    expect(final.proposals[0].summary).toContain("Ingest 2 companies");
    expect(final.proposals[0].note).toContain("1 already-ingested candidate will be skipped");
    expect(fetchRegistryCompanyMock).not.toHaveBeenCalled();
    expect(db.select().from(schema.companies).all()).toHaveLength(1);

    // Confirmation executes: one succeeds, the known one is skipped, one fails.
    fetchRegistryCompanyMock.mockImplementation(async (...raw: unknown[]) => {
      const key = raw[1] as string;
      if (key === "NO:922222222") return { ok: true, company: syntheticFetched };
      return {
        ok: false,
        reason: "not_found",
        detail: `no registry record behind ${key}`,
      };
    });
    const res = await executeConfirmedAction(db, { runId: final.runId, proposalId: final.proposals[0].id });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.result.summary).toContain("Ingested 1 of 3");
    expect(res.result.summary).toContain("1 already present");
    expect(res.result.summary).toContain("Fixture Fail AS");
    const outcomes = (res.result.data as { outcomes: { registryKey: string; ok: boolean; created?: boolean }[] })
      .outcomes;
    expect(outcomes).toHaveLength(3);
    expect(outcomes.find((o) => o.registryKey === "NO:922222222")).toMatchObject({ ok: true, created: true });
    expect(outcomes.find((o) => o.registryKey === "NO:911111111")).toMatchObject({ ok: true, created: false });
    expect(outcomes.find((o) => o.registryKey === "NO:933333333")).toMatchObject({ ok: false });

    // The new company is persisted with provenance and scored; no third record.
    const rows = db.select().from(schema.companies).all();
    expect(rows).toHaveLength(2);
    const created = rows.find((c) => c.registryKey === "NO:922222222");
    expect(created).toBeDefined();
    const provMap = JSON.parse(created?.provJson ?? "{}") as Record<string, Provenance>;
    expect(provMap.name).toMatchObject({ source: "brreg" });
    const scores = db.select().from(schema.scores).all().filter((s) => s.companyId === created?.id);
    expect(scores).toHaveLength(1);
  });

  it("refuses a batch where every candidate is already ingested", async () => {
    const client = scriptedClient([
      toolTurn(
        call("c1", "ingest_companies", {
          candidates: [
            { source: "brreg", registryKey: "NO:911111111", name: "Golden Rør AS", country: "NO" },
          ],
        }),
      ),
      answerTurn("Nothing to do."),
    ]);
    const { final } = await collect(runAgent(db, { question: "ingest golden", now: NOW }, { client }));
    expect(final.proposals).toHaveLength(0);
    const toolMsg = client.requests[1].messages.find((m) => m.role === "tool");
    expect(toolMsg && "content" in toolMsg ? String(toolMsg.content) : "").toContain("already ingested");
  });

  it("fails the proposal typed when nothing new could be ingested", async () => {
    fetchRegistryCompanyMock.mockResolvedValue({
      ok: false,
      reason: "budget_exhausted",
      detail: "hourly request budget exhausted — retry later",
    });
    const client = scriptedClient([
      toolTurn(
        call("c1", "ingest_companies", {
          candidates: [
            { source: "de-handelsregister", registryKey: "DE:R3306:HRB45250", name: "Fixture Werk GmbH", country: "DE" },
          ],
        }),
      ),
      answerTurn("Proposed."),
    ]);
    const { final } = await collect(runAgent(db, { question: "ingest werk", now: NOW }, { client }));
    const res = await executeConfirmedAction(db, { runId: final.runId, proposalId: final.proposals[0].id });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toContain("retry later");
    expect(res.proposal?.status).toBe("failed");
    expect(db.select().from(schema.companies).all()).toHaveLength(1);
  });
});

// ------------------------------------------------------- deterministic path

describe("deterministic fallback discovery (no LLM key)", () => {
  it("parses criteria, runs discovery, lists candidates and proposes ONE batch ingest", async () => {
    discoverCompaniesMock.mockResolvedValue(discoveryResult([candidateNew, candidateKnown]));
    const final = await runAgentToCompletion(db, {
      question: "Find new companies in the live registries: Norwegian plumbing companies with 10 to 50 employees",
      now: NOW,
    });

    expect(final.live).toBe(false);
    // Criteria parsed from the natural-language request.
    const criteria = discoverCompaniesMock.mock.calls[0][0];
    expect(criteria.countries).toEqual(["NO"]);
    expect(criteria.naceCodes?.length).toBeGreaterThan(0);
    expect(criteria.employeesMin).toBe(10);
    expect(criteria.employeesMax).toBe(50);

    // Candidates listed with new-vs-known state; sources reported honestly.
    expect(final.answer).toContain("Live registry discovery");
    expect(final.answer).toContain("Fixture Discovery AS [NO:922222222]");
    expect(final.answer).toContain("NEW");
    expect(final.answer).toContain("already in the database");
    expect(final.answer).toContain("Searched live: brreg (2 of 1234)");
    expect(final.answer).toContain("Skipped:");
    expect(final.answer).toContain("without AI analysis");

    // ONE confirmation-gated batch proposal covering only the new candidate.
    expect(final.proposals).toHaveLength(1);
    expect(final.proposals[0]).toMatchObject({ tool: "ingest_companies", status: "proposed" });
    const args = final.proposals[0].args as { candidates: { registryKey: string }[] };
    expect(args.candidates.map((c) => c.registryKey)).toEqual(["NO:922222222"]);
    // Nothing ingested without confirmation.
    expect(db.select().from(schema.companies).all()).toHaveLength(1);
  });

  it("offers live discovery when a local screen returns thin results", async () => {
    const final = await runAgentToCompletion(db, { question: "Norwegian companies", now: NOW });
    expect(discoverCompaniesMock).not.toHaveBeenCalled();
    expect(final.answer).toContain("Only 1 match in your database");
    expect(final.answer).toContain("find new companies");
  });

  it("turns the candidate-card ingest affordance phrase into an ingest_company proposal", async () => {
    const final = await runAgentToCompletion(db, {
      question: "Ingest Fixture Discovery AS [NO:922222222] (NO) from brreg",
      now: NOW,
    });
    expect(final.proposals).toHaveLength(1);
    expect(final.proposals[0]).toMatchObject({ tool: "ingest_company", status: "proposed" });
    expect(final.proposals[0].args).toMatchObject({
      source: "brreg",
      registryKey: "NO:922222222",
      name: "Fixture Discovery AS",
      country: "NO",
    });
    expect(db.select().from(schema.companies).all()).toHaveLength(1);
  });
});
