import { describe, expect, it } from "vitest";
import type { AgentEvent, ToolDisplay } from "@/ai/agent";
import { detectIntents } from "@/ai/agent/fallback";
import { assistantPrompts } from "@/lib/assistant";
import {
  applyEvent,
  homeSuggestions,
  isLiveSourceTool,
  liveDisplayOfStep,
  newTurn,
  SMALL_UNIVERSE_THRESHOLD,
  turnFromRunRecord,
  type HomeStats,
} from "@/lib/assistant-turns";

/**
 * R-11 source marking + entry-point logic (pure functions): which tools are
 * marked LIVE, how the display payload flows through the turn model (stream
 * AND history replay), the small-universe discovery chip, and the exact
 * round trip between the UI's seeded prompts and the deterministic
 * fallback's intent parser.
 */

const display: ToolDisplay = {
  kind: "registry_candidates",
  title: "Live registry discovery",
  query: "Criteria search: NACE 43 · NO",
  candidates: [
    {
      source: "brreg",
      registryKey: "NO:922222222",
      name: "Fixture Discovery AS",
      country: "NO",
      sizeHint: "24 employees",
    },
  ],
  sources: [
    { source: "brreg", ok: true, count: 1, total: 1234 },
    { source: "cvrapi", ok: false, reason: "unsupported", detail: "no faceted search" },
  ],
};

describe("LIVE source marking (turn model)", () => {
  it("marks exactly the externally fetching tools as live", () => {
    expect(isLiveSourceTool("registry_search")).toBe(true);
    expect(isLiveSourceTool("discover_companies")).toBe(true);
    for (const local of ["screen_companies", "search_companies", "get_company_profile", "list_alerts"]) {
      expect(isLiveSourceTool(local)).toBe(false);
    }
  });

  it("folds the display payload from the event stream into the step", () => {
    let turn = newTurn("t1", "find new companies");
    turn = applyEvent(turn, {
      type: "tool_call_started",
      step: 1,
      tool: "discover_companies",
      args: { countries: ["NO"] },
    } as AgentEvent);
    turn = applyEvent(turn, {
      type: "tool_call_finished",
      step: 1,
      tool: "discover_companies",
      summary: "Live discovery: 1 candidate",
      evidence: [],
      display,
    } as AgentEvent);
    expect(turn.steps).toHaveLength(1);
    const live = liveDisplayOfStep(turn.steps[0]);
    expect(live).not.toBeNull();
    expect(live?.title).toBe("Live registry discovery");
    expect(live?.candidates[0].registryKey).toBe("NO:922222222");
    expect(live?.sources.find((s) => !s.ok)?.detail).toContain("no faceted search");
  });

  it("replays the display payload from a persisted run (history view marks sources too)", () => {
    const turn = turnFromRunRecord({
      id: 7,
      question: "find new companies",
      provider: "deterministic",
      model: null,
      live: false,
      status: "done",
      startedAt: "2026-07-07T00:00:00Z",
      finishedAt: "2026-07-07T00:00:10Z",
      error: null,
      transcript: [
        { type: "user", text: "find new companies", at: "2026-07-07T00:00:00Z" },
        {
          type: "tool",
          tool: "discover_companies",
          args: {},
          summary: "Live discovery: 1 candidate",
          evidence: [],
          display,
          at: "2026-07-07T00:00:05Z",
        },
        { type: "assistant", text: "1 candidate.", at: "2026-07-07T00:00:10Z" },
      ],
      proposals: [],
    });
    expect(liveDisplayOfStep(turn.steps[0])?.candidates).toHaveLength(1);
  });

  it("steps without a display payload render no live block", () => {
    let turn = newTurn("t2", "screen");
    turn = applyEvent(turn, {
      type: "tool_call_started",
      step: 1,
      tool: "screen_companies",
      args: {},
    } as AgentEvent);
    turn = applyEvent(turn, {
      type: "tool_call_finished",
      step: 1,
      tool: "screen_companies",
      summary: "Screened",
      evidence: [],
    } as AgentEvent);
    expect(liveDisplayOfStep(turn.steps[0])).toBeNull();
  });
});

describe("discovery entry points", () => {
  const base: HomeStats = {
    companyCount: 1800,
    unreadAlerts: 0,
    rankedCount: 12,
    enrichQueueCount: 0,
    pipelineCount: 0,
  };

  it("shows the discovery chip on the home greeting while the universe is small", () => {
    const chips = homeSuggestions(base);
    const discover = chips.find((c) => c.id === "discover-live");
    expect(discover).toBeDefined();
    expect(discover?.send).toBe(false);
    expect(discover?.prompt).toContain("Find new companies");
  });

  it("hides the discovery chip on a large universe and on the empty state", () => {
    expect(
      homeSuggestions({ ...base, companyCount: SMALL_UNIVERSE_THRESHOLD }).find((c) => c.id === "discover-live"),
    ).toBeUndefined();
    // Empty universe: the research-first chip leads instead.
    const empty = homeSuggestions({ ...base, companyCount: 0, rankedCount: 0 });
    expect(empty.find((c) => c.id === "discover-live")).toBeUndefined();
    expect(empty.find((c) => c.id === "research-first")).toBeDefined();
  });

  it("the seeded discovery prompt round-trips into the fallback's discovery intent", () => {
    const intents = detectIntents(assistantPrompts.discoverCompanies("Norwegian plumbers, 10-50 employees"));
    expect(intents).toEqual([{ tool: "discover_companies" }]);
    // ...and never degrades into a name lookup for "new companies".
    expect(intents.some((i) => i.tool === "research_company")).toBe(false);
  });

  it("the candidate-card ingest prompt round-trips into the fallback's ingest intent", () => {
    const prompt = assistantPrompts.ingestCandidate({
      name: "Fixture Discovery AS",
      registryKey: "NO:922222222",
      country: "NO",
      source: "brreg",
    });
    expect(detectIntents(prompt)).toEqual([
      {
        tool: "ingest_candidate",
        name: "Fixture Discovery AS",
        registryKey: "NO:922222222",
        country: "NO",
        source: "brreg",
      },
    ]);
  });
});
