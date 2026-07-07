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
import type {
  RegistryCandidate,
  RegistryFetchResult,
  RegistryNameSearchResult,
} from "@/connectors/registry-search";
import type { NormalizedCompany, Provenance } from "@/lib/types";

/**
 * R-08b research tools: registry_search result surfacing and the
 * ingest_company proposal → confirm → execute path. The cross-registry
 * lookup module is mocked with synthetic candidates — tests never hit a
 * live registry or LLM (verify skill); persistence and scoring run for real.
 */

const { searchRegistriesByNameMock, fetchRegistryCompanyMock, enrichCompanyMock } = vi.hoisted(() => ({
  searchRegistriesByNameMock: vi.fn<() => Promise<RegistryNameSearchResult>>(),
  fetchRegistryCompanyMock: vi.fn<() => Promise<RegistryFetchResult>>(),
  enrichCompanyMock: vi.fn<() => Promise<{ enriched: string[] }>>(),
}));

vi.mock("@/connectors/registry-search", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/connectors/registry-search")>();
  return {
    ...actual,
    searchRegistriesByName: searchRegistriesByNameMock,
    fetchRegistryCompany: fetchRegistryCompanyMock,
  };
});

// Confirmed ingests enrich in the same pass (GLEIF LEI/ownership, registry
// depth, webscan) — that step is live network, so it is mocked here.
vi.mock("@/connectors/sync", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/connectors/sync")>();
  return { ...actual, enrichCompany: enrichCompanyMock };
});

const NOW = new Date("2026-07-07T00:00:00Z");
const prov: Provenance = { source: "brreg", ref: "test://fixture", fetchedAt: "2026-06-20T00:00:00Z" };

let db: DB;
let companyA: number; // already-ingested NO company
let thesisId: number;

function seed(): void {
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  db = drizzle(sqlite, { schema }) as unknown as DB;
  migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });

  thesisId = db
    .insert(schema.theses)
    .values({
      name: "Nordic services",
      weightsJson: JSON.stringify({ aq: 0.4, cp: 0.3, so: 0.3 }),
      active: true,
      createdAt: "2026-06-01T00:00:00Z",
      updatedAt: "2026-06-01T00:00:00Z",
    })
    .returning({ id: schema.theses.id })
    .get().id;

  companyA = db
    .insert(schema.companies)
    .values({
      registryKey: "NO:911111111",
      country: "NO",
      name: "Golden Rør AS",
      registryId: "911111111",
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
  // Both prefixes: DEALDIGGA_* is canonical, DEALSCOUT_* still read as fallback.
  delete process.env.DEALDIGGA_AI_PROVIDER;
  delete process.env.DEALDIGGA_AI_SEND_CONFIDENTIAL;
  delete process.env.DEALSCOUT_AI_PROVIDER;
  delete process.env.DEALSCOUT_AI_SEND_CONFIDENTIAL;
  searchRegistriesByNameMock.mockReset();
  fetchRegistryCompanyMock.mockReset();
  enrichCompanyMock.mockReset();
  enrichCompanyMock.mockResolvedValue({ enriched: ["gleif"] });
  seed();
});

// ------------------------------------------------------- scripted provider

interface Scripted extends AiClient {
  requests: AiToolCompletionRequest[];
}

function scriptedClient(turns: AiToolCompletionResult[]): Scripted {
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
  name: "Fixture Ingest AS",
  country: "NO",
  city: "Bergen",
  status: "active",
  registryUrl: "https://virksomhet.brreg.no/nb/oppslag/enheter/922222222",
  sourceRef: "https://data.brreg.no/enhetsregisteret/api/enheter?navn=Fixture+Ingest",
  fetchedAt: "2026-07-07T00:00:00Z",
};

const candidateExisting: RegistryCandidate = {
  ...candidateNew,
  registryKey: "NO:911111111",
  name: "Golden Rør AS",
  city: "Trondheim",
};

const ingestProv: Provenance = {
  source: "brreg",
  ref: "https://data.brreg.no/enhetsregisteret/api/enheter/922222222",
  fetchedAt: "2026-07-07T00:00:00Z",
};

const syntheticFetched: NormalizedCompany = {
  registryKey: "NO:922222222",
  country: "NO",
  name: { value: "Fixture Ingest AS", prov: ingestProv },
  registryId: { value: "922222222", prov: ingestProv },
  status: { value: "active", prov: ingestProv },
  address: { value: { city: "Bergen", postalCode: "5003" }, prov: ingestProv },
  industry: { value: { code: "43.22", system: "NACE", label: "Plumbing" }, prov: ingestProv },
  employees: { value: { count: 12 }, prov: ingestProv },
  officers: {
    list: [{ name: "Ola Eier", role: "CEO", birthYear: 1958, active: true }],
    prov: ingestProv,
  },
  registryUrl: "https://virksomhet.brreg.no/nb/oppslag/enheter/922222222",
};

function searchResult(
  candidates: RegistryCandidate[],
  opts: { deBudgetExhausted?: boolean } = {},
): RegistryNameSearchResult {
  return {
    candidates,
    sources: [
      { source: "brreg", ok: true, count: candidates.length },
      { source: "recherche-entreprises", ok: true, count: 0 },
      { source: "cvrapi", ok: true, count: 0 },
      { source: "gleif", ok: true, count: 0 },
      opts.deBudgetExhausted
        ? {
            source: "de-handelsregister",
            ok: false,
            reason: "budget_exhausted",
            detail: "hourly portal budget too low for a search (0/40 left; ToS cap 60/h) — try again later",
          }
        : { source: "de-handelsregister", ok: true, count: 0 },
    ],
  };
}

// ------------------------------------------------------------ registry_search

describe("registry_search tool (live loop, mocked registry module)", () => {
  it("surfaces candidates, marks already-ingested ones, and reports budget honestly", async () => {
    searchRegistriesByNameMock.mockResolvedValue(
      searchResult([candidateNew, candidateExisting], { deBudgetExhausted: true }),
    );
    const client = scriptedClient([
      toolTurn(call("c1", "registry_search", { name: "Fixture Ingest" })),
      answerTurn("Found 2 registry candidates."),
    ]);
    const { events, final } = await collect(
      runAgent(db, { question: "research Fixture Ingest AS", now: NOW }, { client }),
    );

    expect(final.status).toBe("done");
    const finished = events.find((e) => e.type === "tool_call_finished");
    expect(finished && "summary" in finished ? finished.summary : "").toContain("2 candidates");
    expect(finished && "summary" in finished ? finished.summary : "").toContain("budget exhausted");

    // Evidence points at the live registry hits (kind "registry" + source ref).
    const registryRefs = final.evidence.filter((e) => e.kind === "registry");
    expect(registryRefs).toHaveLength(2);
    expect(registryRefs[0]).toMatchObject({ tool: "registry_search", source: "brreg" });
    expect(registryRefs[0].ref).toContain("data.brreg.no");

    // The model's tool payload carries the ingest annotation + typed outcome.
    const toolMsg = client.requests[1].messages.find((m) => m.role === "tool");
    const payload = toolMsg && "content" in toolMsg ? String(toolMsg.content) : "";
    expect(payload).toContain(`"alreadyIngestedCompanyId":${companyA}`);
    expect(payload).toContain("budget_exhausted");
    expect(payload).toContain("NO:922222222");
  });
});

// ------------------------------------------------------------ ingest_company

describe("ingest_company (proposal → confirm → execute)", () => {
  const ingestArgs = {
    source: "brreg",
    registryKey: "NO:922222222",
    name: "Fixture Ingest AS",
    country: "NO",
  };

  it("proposes without mutating, then ingests + scores on confirmation", async () => {
    fetchRegistryCompanyMock.mockResolvedValue({ ok: true, company: syntheticFetched });
    const client = scriptedClient([
      toolTurn(call("c1", "ingest_company", ingestArgs)),
      answerTurn("Proposed ingesting Fixture Ingest AS — confirm to proceed."),
    ]);
    const { final } = await collect(runAgent(db, { question: "ingest it", now: NOW }, { client }));

    // Nothing fetched or persisted by the loop itself.
    expect(fetchRegistryCompanyMock).not.toHaveBeenCalled();
    expect(db.select().from(schema.companies).all()).toHaveLength(1);
    expect(final.proposals).toHaveLength(1);
    expect(final.proposals[0]).toMatchObject({ tool: "ingest_company", status: "proposed" });
    expect(final.proposals[0].summary).toContain("Fixture Ingest AS [NO:922222222]");

    // Confirmation executes the real ingestion path.
    const res = await executeConfirmedAction(db, { runId: final.runId, proposalId: final.proposals[0].id });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const data = res.result.data as { companyId: number; created: boolean; scores: { status: string; dc: number }[] };
    expect(data.created).toBe(true);

    // Cross-source enrichment runs in the same pass — GLEIF/link data is on
    // the profile immediately, not "after the next scan".
    expect(enrichCompanyMock).toHaveBeenCalledWith(db, data.companyId);
    expect(res.result.summary).toContain("Enriched live from gleif");

    // Persisted with per-field provenance.
    const row = db
      .select()
      .from(schema.companies)
      .all()
      .find((c) => c.registryKey === "NO:922222222");
    expect(row).toBeDefined();
    expect(row?.id).toBe(data.companyId);
    const provMap = JSON.parse(row?.provJson ?? "{}") as Record<string, Provenance>;
    expect(provMap.name).toMatchObject({ source: "brreg", ref: ingestProv.ref });
    const officers = db.select().from(schema.officers).all().filter((o) => o.companyId === data.companyId);
    expect(officers).toHaveLength(1);
    expect(officers[0]).toMatchObject({ name: "Ola Eier", birthYear: 1958, source: "brreg" });

    // Initial score computed against the active thesis; honest DC/status.
    const scores = db.select().from(schema.scores).all().filter((s) => s.companyId === data.companyId);
    expect(scores).toHaveLength(1);
    expect(scores[0].thesisId).toBe(thesisId);
    expect(data.scores).toHaveLength(1);
    expect(data.scores[0].dc).toBeGreaterThanOrEqual(0);
    expect(data.scores[0].dc).toBeLessThanOrEqual(1);
    expect(res.result.summary).toContain(`company ${data.companyId}`);
    expect(res.result.summary).toMatch(/DC \d\.\d{2}/);
    expect(res.result.summary).toContain(data.scores[0].status);

    // Audit trail for the confirmed action.
    const audit = db.select().from(schema.auditLog).all();
    expect(audit.some((a) => a.action === "agent_action_executed")).toBe(true);
  });

  it("refuses to propose ingesting an already-ingested company", async () => {
    const client = scriptedClient([
      toolTurn(
        call("c1", "ingest_company", {
          source: "brreg",
          registryKey: "NO:911111111",
          name: "Golden Rør AS",
          country: "NO",
        }),
      ),
      answerTurn("Already ingested."),
    ]);
    const { final } = await collect(runAgent(db, { question: "ingest golden", now: NOW }, { client }));
    expect(final.proposals).toHaveLength(0);
    const toolMsg = client.requests[1].messages.find((m) => m.role === "tool");
    expect(toolMsg && "content" in toolMsg ? String(toolMsg.content) : "").toContain("already ingested");
  });

  it("fails typed (no crash, no fabrication) when the portal budget is exhausted", async () => {
    fetchRegistryCompanyMock.mockResolvedValue({
      ok: false,
      reason: "budget_exhausted",
      detail: "de-handelsregister: hourly request budget exhausted (40/40 in the last 60 min) — retry later",
    });
    const client = scriptedClient([
      toolTurn(
        call("c1", "ingest_company", {
          source: "de-handelsregister",
          registryKey: "DE:R3306:HRB45250",
          name: "Fixture Werk GmbH",
          country: "DE",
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
    // No company was invented.
    expect(db.select().from(schema.companies).all()).toHaveLength(1);
  });
});

// ------------------------------------------------------- deterministic path

describe("deterministic fallback research chain (no LLM key)", () => {
  it("searches the registries and proposes ingest for a single candidate", async () => {
    searchRegistriesByNameMock.mockResolvedValue(searchResult([candidateNew]));
    const final = await runAgentToCompletion(db, { question: "Research Fixture Ingest AS", now: NOW });

    expect(final.live).toBe(false);
    expect(final.answer).toContain("Live registry search");
    expect(final.answer).toContain("Fixture Ingest AS [NO:922222222]");
    expect(final.proposals).toHaveLength(1);
    expect(final.proposals[0]).toMatchObject({ tool: "ingest_company", status: "proposed" });
    expect(final.proposals[0].args).toMatchObject({ source: "brreg", registryKey: "NO:922222222" });
    expect(final.answer).toContain("without AI analysis");
    // Suggested only — nothing ingested.
    expect(db.select().from(schema.companies).all()).toHaveLength(1);
  });

  it("lists multiple candidates and asks instead of picking one", async () => {
    searchRegistriesByNameMock.mockResolvedValue(
      searchResult(
        [candidateNew, { ...candidateNew, registryKey: "NO:933333333", name: "Fixture Ingest Vest AS" }],
        { deBudgetExhausted: true },
      ),
    );
    const final = await runAgentToCompletion(db, { question: "Research Fixture Ingest", now: NOW });
    expect(final.proposals).toHaveLength(0);
    expect(final.answer).toContain("NO:922222222");
    expect(final.answer).toContain("NO:933333333");
    expect(final.answer).toContain("which registry key");
    // The budget-capped source is reported honestly.
    expect(final.answer).toContain("try again later");
  });

  it("reports zero registry hits honestly", async () => {
    searchRegistriesByNameMock.mockResolvedValue(searchResult([]));
    const final = await runAgentToCompletion(db, { question: "Research Nonexistent Firm XYZ", now: NOW });
    expect(final.proposals).toHaveLength(0);
    expect(final.answer).toContain("No registry candidates found");
  });

  it("routes to the dossier step when the company is already ingested", async () => {
    const final = await runAgentToCompletion(db, { question: "Research Golden Rør AS", now: NOW });
    expect(searchRegistriesByNameMock).not.toHaveBeenCalled();
    expect(final.answer).toContain("already in the database");
    expect(final.proposals).toHaveLength(1);
    expect(final.proposals[0].tool).toBe("generate_dossier");
  });
});
