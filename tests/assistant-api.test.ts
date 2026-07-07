import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import type { DB } from "@/db";
import type { AiClient, AiToolCompletionResult } from "@/ai/types";
import { runAgentToCompletion, type AgentEvent, type ProposedAction } from "@/ai/agent";
import { parseNdjsonChunk } from "@/lib/assistant";
import { agentEventStream } from "@/app/api/assistant/stream";
import { GET as assistantGET, POST as assistantPOST } from "@/app/api/assistant/route";
import { POST as actionsPOST } from "@/app/api/assistant/actions/route";
import { GET as runGET } from "@/app/api/assistant/runs/[id]/route";

/**
 * R-09 assistant API tests: same-origin enforcement, the ndjson event-stream
 * shape, and the confirm/reject flow — through the real route handlers over
 * a throwaway file db (getDb reads DEALDIGGA_DB_PATH, set below before the
 * first handler call), plus a scripted fake provider where the flow needs a
 * live-style tool call (tests/agent.test.ts pattern). No live registry or
 * LLM calls anywhere.
 */

// getDb() is lazy — the env var below is honored on first handler call.
process.env.DEALDIGGA_DB_PATH = path.join(
  fs.mkdtempSync(path.join(os.tmpdir(), "dealdigga-r09-")),
  "assistant-api.db",
);
delete process.env.OPENAI_API_KEY;
delete process.env.ANTHROPIC_API_KEY;
// Both prefixes: DEALDIGGA_* is canonical, DEALSCOUT_* still read as fallback.
delete process.env.DEALDIGGA_AI_PROVIDER;
delete process.env.DEALDIGGA_AI_SEND_CONFIDENTIAL;
delete process.env.DEALSCOUT_AI_PROVIDER;
delete process.env.DEALSCOUT_AI_SEND_CONFIDENTIAL;

const BASE = "http://127.0.0.1:3000";

let db: DB;
let companyA: number;

beforeAll(async () => {
  const { getDb } = await import("@/db");
  db = getDb();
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
      city: "Trondheim",
      provJson: JSON.stringify({
        name: { source: "brreg", ref: "test://fixture", fetchedAt: "2026-06-20T00:00:00Z" },
      }),
      firstSeenAt: "2026-06-01T00:00:00Z",
      lastSyncedAt: "2026-06-20T00:00:00Z",
    })
    .returning({ id: schema.companies.id })
    .get().id;
});

// ------------------------------------------------------------- test utils

function post(url: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", host: "127.0.0.1:3000", ...headers },
    body: JSON.stringify(body),
  });
}

async function readEvents(res: Response): Promise<AgentEvent[]> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const events: unknown[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    const chunk = decoder.decode(value ?? new Uint8Array(), { stream: !done });
    const parsed = parseNdjsonChunk(buffer, done ? `${chunk}\n` : chunk);
    buffer = parsed.rest;
    events.push(...parsed.events);
    if (done) break;
  }
  return events as AgentEvent[];
}

function scriptedClient(turns: AiToolCompletionResult[]): AiClient {
  let i = 0;
  return {
    id: "openai",
    label: "Scripted · fake-model",
    live: true,
    async complete() {
      throw new Error("not used");
    },
    async completeWithTools() {
      const turn = turns[Math.min(i, turns.length - 1)];
      i += 1;
      return turn;
    },
  };
}

// ------------------------------------------------------------ same-origin

describe("same-origin enforcement (mutating routes)", () => {
  it("rejects a cross-origin POST /api/assistant before touching the agent", async () => {
    const res = await assistantPOST(
      post(`${BASE}/api/assistant`, { question: "x" }, { origin: "http://evil.example" }),
    );
    expect(res.status).toBe(403);
  });

  it("rejects a cross-origin POST /api/assistant/actions", async () => {
    const res = await actionsPOST(
      post(
        `${BASE}/api/assistant/actions`,
        { runId: 1, proposalId: "p1", decision: "confirm" },
        { origin: "http://evil.example" },
      ),
    );
    expect(res.status).toBe(403);
  });

  it("validates the question body", async () => {
    const missing = await assistantPOST(post(`${BASE}/api/assistant`, {}));
    expect(missing.status).toBe(400);
    const oversize = await assistantPOST(
      post(`${BASE}/api/assistant`, { question: "x".repeat(9000) }),
    );
    expect(oversize.status).toBe(400);
  });

  it("validates the actions body", async () => {
    const res = await actionsPOST(
      post(`${BASE}/api/assistant/actions`, { runId: 1, decision: "maybe" }),
    );
    expect(res.status).toBe(400);
  });
});

// ------------------------------------------------------- event stream shape

describe("event stream shape", () => {
  it("streams run_started → tool events → final as ndjson (scripted live client)", async () => {
    const mem = drizzle(new Database(":memory:"), { schema }) as unknown as DB;
    migrate(mem, { migrationsFolder: path.join(process.cwd(), "drizzle") });
    mem
      .insert(schema.companies)
      .values({
        registryKey: "NO:922222222",
        country: "NO",
        name: "Stream Fixture AS",
        provJson: "{}",
        firstSeenAt: "2026-06-01T00:00:00Z",
        lastSyncedAt: "2026-06-20T00:00:00Z",
      })
      .run();
    const client = scriptedClient([
      {
        text: null,
        toolCalls: [{ id: "c1", name: "screen_companies", arguments: { countries: ["NO"] } }],
        stopReason: "tool_calls",
      },
      { text: "One Norwegian company.", toolCalls: [], stopReason: "end" },
    ]);
    const stream = agentEventStream(mem, { question: "norwegian targets" }, { client });
    const events = await readEvents(new Response(stream));

    expect(events[0].type).toBe("run_started");
    expect(events[0]).toMatchObject({ provider: "openai", live: true });
    const types = events.map((e) => e.type);
    expect(types).toContain("tool_call_started");
    expect(types).toContain("tool_call_finished");
    expect(types[types.length - 1]).toBe("final");
    const started = events.find((e) => e.type === "tool_call_started");
    expect(started).toMatchObject({ tool: "screen_companies", args: { countries: ["NO"] } });
    const final = events[events.length - 1];
    expect(final.type === "final" && final.answer).toBe("One Norwegian company.");
  });

  it("streams the deterministic fallback with grounded facts (no key, via the route)", async () => {
    const res = await assistantPOST(
      post(`${BASE}/api/assistant`, { question: "Norwegian companies" }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("ndjson");
    const events = await readEvents(res);
    expect(events[0]).toMatchObject({ type: "run_started", provider: "fallback", live: false });
    const final = events[events.length - 1];
    expect(final.type).toBe("final");
    if (final.type === "final") {
      expect(final.answer).toContain("Golden Rør AS [NO:911111111]");
      expect(final.answer).toContain("without AI analysis");
      expect(final.evidence.some((e) => e.registryKey === "NO:911111111")).toBe(true);
    }
  });
});

// -------------------------------------------------------- confirm / reject

describe("confirm/reject flow through the routes", () => {
  async function runProposal(question: string): Promise<{ runId: number; proposal: ProposedAction }> {
    const res = await assistantPOST(post(`${BASE}/api/assistant`, { question }));
    const events = await readEvents(res);
    const final = events[events.length - 1];
    if (final.type !== "final") throw new Error(`run did not finish: ${JSON.stringify(final)}`);
    expect(final.proposals).toHaveLength(1);
    return { runId: final.runId, proposal: final.proposals[0] };
  }

  it("confirm executes exactly once and mutates state", async () => {
    const { runId, proposal } = await runProposal("Add Golden Rør AS to the pipeline");
    expect(proposal.status).toBe("proposed");
    // Proposed only — nothing mutated yet.
    expect(db.select().from(schema.pipelineItems).all()).toHaveLength(0);

    const ok = await actionsPOST(
      post(`${BASE}/api/assistant/actions`, { runId, proposalId: proposal.id, decision: "confirm" }),
    );
    expect(ok.status).toBe(200);
    const data = (await ok.json()) as { ok: boolean; proposal: ProposedAction };
    expect(data.ok).toBe(true);
    expect(data.proposal.status).toBe("executed");
    const rows = db.select().from(schema.pipelineItems).all();
    expect(rows).toHaveLength(1);
    expect(rows[0].companyId).toBe(companyA);

    // Resolved proposals cannot run twice.
    const again = await actionsPOST(
      post(`${BASE}/api/assistant/actions`, { runId, proposalId: proposal.id, decision: "confirm" }),
    );
    expect(again.status).toBe(409);
  });

  it("reject blocks later execution", async () => {
    const { runId, proposal } = await runProposal("Watch Golden Rør AS");
    const rejected = await actionsPOST(
      post(`${BASE}/api/assistant/actions`, { runId, proposalId: proposal.id, decision: "reject" }),
    );
    expect(rejected.status).toBe(200);
    const confirmAfter = await actionsPOST(
      post(`${BASE}/api/assistant/actions`, { runId, proposalId: proposal.id, decision: "confirm" }),
    );
    expect(confirmAfter.status).toBe(409);
  });

  it("unknown runs and proposals return 404", async () => {
    const res = await actionsPOST(
      post(`${BASE}/api/assistant/actions`, { runId: 999_999, proposalId: "p1", decision: "reject" }),
    );
    expect(res.status).toBe(404);
  });

  it("reason-required proposals refuse to execute without a reason (R-02)", async () => {
    const item = db.select().from(schema.pipelineItems).get()!;
    // A scripted live client proposes the guarded stage move.
    const client = scriptedClient([
      {
        text: null,
        toolCalls: [
          {
            id: "c1",
            name: "move_pipeline_stage",
            arguments: { pipelineItemId: item.id, targetStage: "passed" },
          },
        ],
        stopReason: "tool_calls",
      },
      { text: "Proposed passing.", toolCalls: [], stopReason: "end" },
    ]);
    const final = await runAgentToCompletion(db, { question: "pass on it" }, { client });
    expect(final.proposals[0].requiresReason).toBe(true);

    const noReason = await actionsPOST(
      post(`${BASE}/api/assistant/actions`, {
        runId: final.runId,
        proposalId: final.proposals[0].id,
        decision: "confirm",
      }),
    );
    expect(noReason.status).toBe(400);
    expect(db.select().from(schema.pipelineItems).get()!.stage).not.toBe("passed");

    const withReason = await actionsPOST(
      post(`${BASE}/api/assistant/actions`, {
        runId: final.runId,
        proposalId: final.proposals[0].id,
        decision: "confirm",
        reason: "Valuation gap too wide",
      }),
    );
    expect(withReason.status).toBe(200);
    const row = db.select().from(schema.pipelineItems).get()!;
    expect(row.stage).toBe("passed");
    expect(row.notes).toContain("Valuation gap too wide");
  });
});

// ----------------------------------------------------------------- history

describe("history endpoints", () => {
  it("GET /api/assistant lists runs, the tool catalog and provider status", async () => {
    const res = await assistantGET(new Request(`${BASE}/api/assistant`));
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      runs: { id: number; question: string; status: string }[];
      tools: { name: string; description: string }[];
      ai: { provider: string; live: boolean };
      sendConfidential: boolean;
    };
    expect(data.runs.length).toBeGreaterThan(0);
    expect(data.runs.every((r) => typeof r.question === "string")).toBe(true);
    const toolNames = data.tools.map((t) => t.name);
    expect(toolNames).toContain("screen_companies");
    expect(toolNames).toContain("add_to_pipeline");
    expect(data.ai).toMatchObject({ provider: "fallback", live: false });
    expect(data.sendConfidential).toBe(false);
  });

  it("GET /api/assistant/runs/[id] replays one run with transcript + proposals", async () => {
    const listRes = await assistantGET(new Request(`${BASE}/api/assistant?limit=1`));
    const { runs } = (await listRes.json()) as { runs: { id: number }[] };
    const res = await runGET(new Request(`${BASE}/api/assistant/runs/${runs[0].id}`), {
      params: Promise.resolve({ id: String(runs[0].id) }),
    });
    expect(res.status).toBe(200);
    const { run } = (await res.json()) as {
      run: { id: number; transcript: unknown[]; proposals: unknown[] };
    };
    expect(run.id).toBe(runs[0].id);
    expect(Array.isArray(run.transcript)).toBe(true);
    expect(run.transcript.length).toBeGreaterThan(0);
  });

  it("rejects bad run ids", async () => {
    const bad = await runGET(new Request(`${BASE}/api/assistant/runs/abc`), {
      params: Promise.resolve({ id: "abc" }),
    });
    expect(bad.status).toBe(400);
    const missing = await runGET(new Request(`${BASE}/api/assistant/runs/999999`), {
      params: Promise.resolve({ id: "999999" }),
    });
    expect(missing.status).toBe(404);
  });
});
