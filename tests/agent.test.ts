import path from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import type { DB } from "@/db";
import { setSetting } from "@/ai/providers";
import type { AiClient, AiToolCompletionRequest, AiToolCompletionResult } from "@/ai/types";
import {
  AGENT_TOOLS,
  agentToolSpecs,
  executeConfirmedAction,
  getAgentRun,
  listAgentRuns,
  rejectProposedAction,
  runAgent,
  runAgentToCompletion,
  type AgentEvent,
  type AgentRunFinal,
} from "@/ai/agent";
import type { DealScoreResult, Provenance } from "@/lib/types";

/**
 * R-08 agent runtime tests. A scripted fake provider stands in for the LLM —
 * no live registry or LLM calls anywhere (verify skill). Fixtures are
 * synthetic and test-only.
 */

const NOW = new Date("2026-07-07T00:00:00Z");
const prov: Provenance = { source: "brreg", ref: "test://fixture", fetchedAt: "2026-06-20T00:00:00Z" };

let db: DB;
let companyA: number; // scored NO company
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
      profitMinEur: 400_000,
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
      industryCode: "43.22",
      industryLabel: "Plumbing",
      employeesCount: 24,
      provJson: JSON.stringify({ name: prov }),
      firstSeenAt: "2026-06-01T00:00:00Z",
      lastSyncedAt: "2026-06-20T00:00:00Z",
    })
    .returning({ id: schema.companies.id })
    .get().id;

  // A second, unscored company so screens/searches have a non-hit to ignore.
  db.insert(schema.companies)
    .values({
      registryKey: "DK:22222222",
      country: "DK",
      name: "Sparse Kloak ApS",
      provJson: "{}",
      firstSeenAt: "2026-06-01T00:00:00Z",
      lastSyncedAt: "2026-06-20T00:00:00Z",
    })
    .run();

  db.insert(schema.officers)
    .values({
      companyId: companyA,
      name: "Kari Nordmann",
      role: "CEO",
      birthYear: 1962,
      active: true,
      source: "brreg",
      ref: "test://officer",
      fetchedAt: "2026-06-20T00:00:00Z",
    })
    .run();
  db.insert(schema.financials)
    .values({
      companyId: companyA,
      year: 2025,
      currency: "NOK",
      revenue: 60_000_000,
      netIncome: 7_000_000,
      source: "brreg",
      ref: "test://fin",
      fetchedAt: "2026-06-20T00:00:00Z",
    })
    .run();

  const result: DealScoreResult = {
    status: "ranked",
    dealScore: 72,
    dealScoreRaw: 80,
    tier: "B",
    dataConfidence: 0.41,
    dimensions: [],
    factors: [],
    flags: [],
    frameworkVersion: "test",
    asOf: "2026-07-01",
  };
  db.insert(schema.scores)
    .values({
      companyId: companyA,
      thesisId,
      status: "ranked",
      statusReason: null,
      dealScore: 72,
      dealScoreRaw: 80,
      tier: "B",
      aq: 65,
      cp: 80,
      so: 55,
      dc: 0.41,
      flagsJson: "[]",
      resultJson: JSON.stringify(result),
      frameworkVersion: "test",
      computedAt: "2026-07-01T00:00:00Z",
    })
    .run();
}

beforeEach(() => {
  // Force the deterministic provider unless a scripted client is injected.
  delete process.env.OPENAI_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  // Both prefixes: DEALDIGGA_* is canonical, DEALSCOUT_* still read as fallback.
  delete process.env.DEALDIGGA_AI_PROVIDER;
  delete process.env.DEALDIGGA_AI_SEND_CONFIDENTIAL;
  delete process.env.DEALSCOUT_AI_PROVIDER;
  delete process.env.DEALSCOUT_AI_SEND_CONFIDENTIAL;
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
const toolTurn = (...calls: { id: string; name: string; arguments: Record<string, unknown> }[]): AiToolCompletionResult => ({
  text: null,
  toolCalls: calls,
  stopReason: "tool_calls",
});

async function collect(gen: AsyncGenerator<AgentEvent, AgentRunFinal>) {
  const events: AgentEvent[] = [];
  let next = await gen.next();
  while (!next.done) {
    events.push(next.value);
    next = await gen.next();
  }
  return { events, final: next.value };
}

// ------------------------------------------------------------------- specs

describe("tool registry", () => {
  it("exposes valid JSON-Schema specs for every tool", () => {
    const specs = agentToolSpecs();
    expect(specs.length).toBe(AGENT_TOOLS.length);
    for (const s of specs) {
      expect(s.name).toBeTruthy();
      expect(s.description).toBeTruthy();
      expect((s.parameters as { type?: string }).type).toBe("object");
    }
  });

  it("splits into read and act tools as specified", () => {
    const reads = AGENT_TOOLS.filter((t) => t.kind === "read").map((t) => t.name).sort();
    const acts = AGENT_TOOLS.filter((t) => t.kind === "act").map((t) => t.name).sort();
    expect(reads).toEqual([
      "discover_companies",
      "get_company_profile",
      "list_alerts",
      "list_pipeline",
      "list_theses",
      "registry_search",
      "screen_companies",
      "search_companies",
    ]);
    expect(acts).toEqual([
      "add_to_pipeline",
      "draft_owner_letter",
      "generate_dossier",
      "ingest_companies",
      "ingest_company",
      "move_pipeline_stage",
      "run_scan",
      "set_watch",
    ]);
  });
});

// ------------------------------------------------------------ live tool loop

describe("live loop with a scripted provider", () => {
  it("dispatches read tools, feeds results back, and grounds the final answer", async () => {
    const client = scriptedClient([
      toolTurn(call("c1", "screen_companies", { countries: ["NO"] })),
      answerTurn("Golden Rør AS [NO:911111111] is the only ranked Norwegian company."),
    ]);
    const { events, final } = await collect(runAgent(db, { question: "Show Norwegian targets", now: NOW }, { client }));

    expect(final.status).toBe("done");
    expect(final.live).toBe(true);
    expect(final.answer).toContain("NO:911111111");
    const started = events.filter((e) => e.type === "tool_call_started");
    const finished = events.filter((e) => e.type === "tool_call_finished");
    expect(started).toHaveLength(1);
    expect(finished).toHaveLength(1);
    expect(finished[0]).toMatchObject({ tool: "screen_companies" });

    // Evidence carries stored provenance (source + fetchedAt).
    expect(final.evidence.length).toBeGreaterThan(0);
    expect(final.evidence[0]).toMatchObject({ registryKey: "NO:911111111", source: "brreg" });
    expect(final.evidence[0].fetchedAt).toBeTruthy();

    // Second model turn saw the tool result as a tool message with real data.
    const toolMsg = client.requests[1].messages.find((m) => m.role === "tool");
    expect(toolMsg).toBeDefined();
    expect(toolMsg && "content" in toolMsg ? toolMsg.content : "").toContain("Golden Rør AS");

    // Run persisted for history: transcript replays user → tool → assistant.
    const run = getAgentRun(db, final.runId);
    expect(run?.status).toBe("done");
    expect(run?.transcript.map((t) => t.type)).toEqual(["user", "tool", "assistant"]);
    expect(listAgentRuns(db, 5).some((r) => r.id === final.runId)).toBe(true);
  });

  it("terminates at the step budget when the model keeps calling tools", async () => {
    const client = scriptedClient([toolTurn(call("c1", "list_alerts", {}))]); // repeats forever
    const { events, final } = await collect(runAgent(db, { question: "loop", maxSteps: 3, now: NOW }, { client }));
    expect(final.status).toBe("done");
    expect(events.filter((e) => e.type === "tool_call_finished")).toHaveLength(3);
    expect(final.answer).toContain("tool budget");
    expect(client.requests).toHaveLength(3);
  });

  it("feeds schema-invalid arguments back as tool errors and keeps going", async () => {
    const client = scriptedClient([
      toolTurn(call("c1", "screen_companies", { countries: ["NORWAY"], limit: 9999 })),
      answerTurn("Could not run that filter."),
    ]);
    const { events, final } = await collect(runAgent(db, { question: "bad args", now: NOW }, { client }));
    expect(final.status).toBe("done");
    const finished = events.find((e) => e.type === "tool_call_finished");
    expect(finished && "error" in finished ? finished.error : undefined).toContain("Invalid arguments");
    const toolMsg = client.requests[1].messages.find((m) => m.role === "tool");
    expect(toolMsg && "content" in toolMsg ? toolMsg.content : "").toContain("Invalid arguments");
  });
});

// --------------------------------------------------------- confirmation gate

describe("confirmation gating (ACT proposals never auto-execute)", () => {
  it("emits a proposal, mutates nothing, and executes only on confirmation", async () => {
    const client = scriptedClient([
      toolTurn(call("c1", "add_to_pipeline", { companyId: companyA, thesisId })),
      answerTurn("I proposed adding Golden Rør AS to the pipeline — confirm to proceed."),
    ]);
    const { events, final } = await collect(runAgent(db, { question: "Add Golden Rør to pipeline", now: NOW }, { client }));

    // Nothing mutated by the loop itself.
    expect(db.select().from(schema.pipelineItems).all()).toHaveLength(0);
    const proposalEvents = events.filter((e) => e.type === "proposal");
    expect(proposalEvents).toHaveLength(1);
    expect(final.proposals).toHaveLength(1);
    expect(final.proposals[0]).toMatchObject({ tool: "add_to_pipeline", status: "proposed" });

    // The model was told the action is NOT executed.
    const toolMsg = client.requests[1].messages.find((m) => m.role === "tool");
    expect(toolMsg && "content" in toolMsg ? toolMsg.content : "").toContain("NOT executed");

    // Human confirmation is the only execution path.
    const res = await executeConfirmedAction(db, { runId: final.runId, proposalId: final.proposals[0].id });
    expect(res.ok).toBe(true);
    const rows = db.select().from(schema.pipelineItems).all();
    expect(rows).toHaveLength(1);
    expect(rows[0].companyId).toBe(companyA);

    // Audit trail (security charter §7.1).
    const audit = db.select().from(schema.auditLog).all();
    expect(audit.some((a) => a.action === "agent_action_executed")).toBe(true);

    // Idempotence: a resolved proposal cannot run twice.
    const again = await executeConfirmedAction(db, { runId: final.runId, proposalId: final.proposals[0].id });
    expect(again.ok).toBe(false);
    expect(again.ok === false && again.error).toContain("already executed");
  });

  it("rejecting a proposal blocks later execution", async () => {
    const client = scriptedClient([
      toolTurn(call("c1", "set_watch", { companyId: companyA, watch: true })),
      answerTurn("Proposed watching."),
    ]);
    const { final } = await collect(runAgent(db, { question: "watch it", now: NOW }, { client }));
    const rejected = rejectProposedAction(db, { runId: final.runId, proposalId: final.proposals[0].id });
    expect(rejected.ok).toBe(true);
    const res = await executeConfirmedAction(db, { runId: final.runId, proposalId: final.proposals[0].id });
    expect(res.ok).toBe(false);
    // Watchlist untouched.
    const setting = db.select().from(schema.settings).where(eq(schema.settings.key, "watchlist")).get();
    expect(setting?.value ?? "[]").toBe("[]");
  });

  it("stage moves to passed require a stored reason (R-02 confirm-reason)", async () => {
    const item = db
      .insert(schema.pipelineItems)
      .values({ companyId: companyA, thesisId, stage: "loi", createdAt: "2026-07-01T00:00:00Z", updatedAt: "2026-07-01T00:00:00Z" })
      .returning({ id: schema.pipelineItems.id })
      .get();
    const client = scriptedClient([
      toolTurn(call("c1", "move_pipeline_stage", { pipelineItemId: item.id, targetStage: "passed" })),
      answerTurn("Proposed passing on the deal."),
    ]);
    const { final } = await collect(runAgent(db, { question: "pass on it", now: NOW }, { client }));
    expect(final.proposals[0].requiresReason).toBe(true);

    const noReason = await executeConfirmedAction(db, { runId: final.runId, proposalId: final.proposals[0].id });
    expect(noReason.ok).toBe(false);
    expect(noReason.ok === false && noReason.error).toContain("reason");
    expect(db.select().from(schema.pipelineItems).get()?.stage).toBe("loi");

    const withReason = await executeConfirmedAction(db, {
      runId: final.runId,
      proposalId: final.proposals[0].id,
      reason: "Valuation gap too wide",
    });
    expect(withReason.ok).toBe(true);
    const row = db.select().from(schema.pipelineItems).get();
    expect(row?.stage).toBe("passed");
    expect(row?.notes).toContain("Valuation gap too wide");
  });
});

// ------------------------------------------------------------- egress gate

describe("§6.3 confidential-egress gate on live prompts", () => {
  const script = () =>
    scriptedClient([
      toolTurn(call("c1", "list_theses", {}), call("c2", "list_pipeline", {})),
      answerTurn("Done."),
    ]);

  beforeEach(() => {
    db.insert(schema.pipelineItems)
      .values({
        companyId: companyA,
        thesisId,
        stage: "in_dialogue",
        notes: "SECRET-NOTE offer 4.2x",
        valuationJson: JSON.stringify({ multiple: 4.2 }),
        createdAt: "2026-07-01T00:00:00Z",
        updatedAt: "2026-07-01T00:00:00Z",
      })
      .run();
  });

  it("keeps thesis params, notes and valuations out of prompts by default", async () => {
    const client = script();
    const { final } = await collect(runAgent(db, { question: "status?", now: NOW }, { client }));
    expect(final.status).toBe("done");
    const toolPayloads = client.requests[1].messages
      .filter((m) => m.role === "tool")
      .map((m) => ("content" in m ? m.content : ""))
      .join("\n");
    expect(toolPayloads).not.toContain("SECRET-NOTE");
    expect(toolPayloads).not.toContain("4.2");
    expect(toolPayloads).not.toContain("profitMinEur");
    expect(toolPayloads).toContain("redacted");
    // The stage itself (workflow state) stays usable.
    expect(toolPayloads).toContain("in_dialogue");
  });

  it("includes them only after the explicit opt-in", async () => {
    setSetting(db, "ai_send_confidential", "true");
    const client = script();
    await collect(runAgent(db, { question: "status?", now: NOW }, { client }));
    const toolPayloads = client.requests[1].messages
      .filter((m) => m.role === "tool")
      .map((m) => ("content" in m ? m.content : ""))
      .join("\n");
    expect(toolPayloads).toContain("SECRET-NOTE");
    expect(toolPayloads).toContain("profitMinEur");
  });
});

// -------------------------------------------------------- deterministic path

describe("deterministic fallback (no LLM key)", () => {
  it("answers a screening question with grounded facts and citations", async () => {
    const final = await runAgentToCompletion(db, {
      question: "Norwegian companies with profit at least 500k",
      now: NOW,
    });
    expect(final.live).toBe(false);
    expect(final.provider).toBe("fallback");
    expect(final.answer).toContain("Executed screener query");
    expect(final.answer).toContain("countries: NO");
    expect(final.answer).toContain("Golden Rør AS [NO:911111111]");
    expect(final.answer).toContain("DealScore 72");
    expect(final.answer).toContain("without AI analysis");
    expect(final.evidence.some((e) => e.registryKey === "NO:911111111")).toBe(true);
    // Run persisted like any other.
    expect(getAgentRun(db, final.runId)?.status).toBe("done");
  });

  it("suggests (never executes) actions parsed from the request", async () => {
    const final = await runAgentToCompletion(db, {
      question: "Add Golden Rør AS to the pipeline",
      now: NOW,
    });
    expect(final.proposals).toHaveLength(1);
    expect(final.proposals[0]).toMatchObject({ tool: "add_to_pipeline", status: "proposed" });
    expect(final.answer).toContain("Suggested actions (not executed");
    expect(db.select().from(schema.pipelineItems).all()).toHaveLength(0);

    // The suggestion is executable through the same confirmation gateway.
    const res = await executeConfirmedAction(db, { runId: final.runId, proposalId: final.proposals[0].id });
    expect(res.ok).toBe(true);
    expect(db.select().from(schema.pipelineItems).all()).toHaveLength(1);
  });

  it("refuses ambiguous company references instead of guessing", async () => {
    db.insert(schema.companies)
      .values({
        registryKey: "NO:933333333",
        country: "NO",
        name: "Golden Rør Vest AS",
        provJson: "{}",
        firstSeenAt: "2026-06-01T00:00:00Z",
        lastSyncedAt: "2026-06-20T00:00:00Z",
      })
      .run();
    const final = await runAgentToCompletion(db, { question: "Add Golden Rør to the pipeline", now: NOW });
    expect(final.proposals).toHaveLength(0);
    expect(final.answer).toContain("ambiguous");
    expect(final.answer).toContain("NO:911111111");
    expect(final.answer).toContain("NO:933333333");
  });

  it("reports zero hits honestly — never substitutes world knowledge", async () => {
    const final = await runAgentToCompletion(db, { question: "companies in Austria", now: NOW });
    expect(final.answer).toContain("No matching records");
    expect(final.answer).toContain("without AI analysis");
  });

  it("proposes a scan against the single active thesis", async () => {
    const final = await runAgentToCompletion(db, { question: "Run a scan of the registries", now: NOW });
    expect(final.proposals).toHaveLength(1);
    expect(final.proposals[0].tool).toBe("run_scan");
    expect(final.proposals[0].args).toMatchObject({ thesisId });
    // Proposed only — no sync run was started.
    expect(db.select().from(schema.syncRuns).all()).toHaveLength(0);
  });
});
