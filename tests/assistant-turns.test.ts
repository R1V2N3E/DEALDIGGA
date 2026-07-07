import { describe, expect, it } from "vitest";
import type { AgentEvent, AgentRunRecord, EvidenceRef, ProposedAction, ToolDisplay } from "@/ai/agent";
import {
  applyEvent,
  companyIdsFromEvidence,
  currentPhase,
  executingPhrase,
  formatElapsed,
  groupLabel,
  groupSteps,
  homeSuggestions,
  newTurn,
  phaseLine,
  proposalDocumentId,
  toolLabel,
  turnFromRunRecord,
  type HomeStats,
  type StepState,
} from "@/lib/assistant-turns";

/**
 * R-10 chat-first pure logic: the shared turn model (fold AgentEvents into a
 * renderable turn, replay persisted runs), the designed-result helpers
 * (company cards from evidence, inline documents from executed proposals)
 * and the home suggestion chips. R-13 adds the plain-language activity
 * model: phase-line mapping, read-step grouping and elapsed formatting.
 * No React, no db, no network.
 */

const ev = (partial: Partial<EvidenceRef> & Pick<EvidenceRef, "kind" | "label">): EvidenceRef => ({
  tool: "screen_companies",
  ...partial,
});

// ------------------------------------------------------------- applyEvent

describe("applyEvent", () => {
  it("folds a full stream into a done turn", () => {
    let t = newTurn("t-1", "top targets?");
    const events: AgentEvent[] = [
      { type: "run_started", runId: 7, provider: "fallback", model: null, live: false },
      { type: "tool_call_started", step: 1, tool: "screen_companies", args: { countries: ["NO"] } },
      {
        type: "tool_call_finished",
        step: 1,
        tool: "screen_companies",
        summary: "Screened companies: 3 matches, returned 3",
        evidence: [ev({ kind: "company", label: "Spilka", companyId: 4 })],
      },
      { type: "final", runId: 7, answer: "Here are your targets.", evidence: [], proposals: [] },
    ];
    for (const e of events) t = applyEvent(t, e);
    expect(t.runId).toBe(7);
    expect(t.live).toBe(false);
    expect(t.steps).toHaveLength(1);
    expect(t.steps[0].done).toBe(true);
    expect(t.steps[0].evidence[0].companyId).toBe(4);
    expect(t.final?.answer).toBe("Here are your targets.");
    expect(t.status).toBe("done");
  });

  it("matches finish events to the most recent unfinished call of that tool", () => {
    let t = newTurn("t-1", "q");
    t = applyEvent(t, { type: "tool_call_started", step: 1, tool: "screen_companies", args: { a: 1 } });
    t = applyEvent(t, { type: "tool_call_started", step: 2, tool: "screen_companies", args: { a: 2 } });
    t = applyEvent(t, {
      type: "tool_call_finished",
      step: 2,
      tool: "screen_companies",
      summary: "second",
      evidence: [],
    });
    expect(t.steps[1].done).toBe(true);
    expect(t.steps[0].done).toBe(false);
  });

  it("synthesizes a step for a finish without a start (proposal path)", () => {
    let t = newTurn("t-1", "q");
    t = applyEvent(t, {
      type: "tool_call_finished",
      step: 1,
      tool: "add_to_pipeline",
      summary: "proposed",
      evidence: [],
    });
    expect(t.steps).toHaveLength(1);
    expect(t.steps[0].done).toBe(true);
  });

  it("records errors as an error turn", () => {
    let t = newTurn("t-1", "q");
    t = applyEvent(t, { type: "error", runId: 3, message: "boom" });
    expect(t.status).toBe("error");
    expect(t.error).toBe("boom");
  });

  it("never mutates the input turn", () => {
    const t = newTurn("t-1", "q");
    applyEvent(t, { type: "text", text: "thinking" });
    expect(t.texts).toEqual([]);
  });

  it("drops the streamed closing text when the final answer repeats it (no double render)", () => {
    let t = newTurn("t-1", "q");
    t = applyEvent(t, { type: "text", text: "Interim reasoning." });
    t = applyEvent(t, { type: "text", text: "Here are your targets." });
    t = applyEvent(t, {
      type: "final",
      runId: 7,
      answer: "Here are your targets.",
      evidence: [],
      proposals: [],
    });
    expect(t.texts).toEqual(["Interim reasoning."]);
    expect(t.final?.answer).toBe("Here are your targets.");
  });

  it("keeps the last text when the final answer differs (budget-stop excepted)", () => {
    let t = newTurn("t-1", "q");
    t = applyEvent(t, { type: "text", text: "Looking things up." });
    t = applyEvent(t, {
      type: "final",
      runId: 7,
      answer: "A different final answer.",
      evidence: [],
      proposals: [],
    });
    expect(t.texts).toEqual(["Looking things up."]);

    // Budget stop: the answer embeds the last text plus a stop note — still deduped.
    let b = newTurn("t-2", "q");
    b = applyEvent(b, { type: "text", text: "Partial findings." });
    b = applyEvent(b, {
      type: "final",
      runId: 8,
      answer: "Partial findings.\n\nStopped at the 6-step tool budget.",
      evidence: [],
      proposals: [],
    });
    expect(b.texts).toEqual([]);
  });
});

// ------------------------------------------------------- turnFromRunRecord

describe("turnFromRunRecord", () => {
  const run: AgentRunRecord = {
    id: 12,
    startedAt: "2026-07-07T08:00:00Z",
    finishedAt: "2026-07-07T08:00:05Z",
    status: "done",
    question:
      "top targets\n\n--- Page context (auto-attached; what the user is viewing now) ---\nroute: /\n--- End page context ---",
    provider: "fallback",
    model: null,
    live: false,
    transcript: [
      { type: "user", text: "top targets", at: "t0" },
      {
        type: "tool",
        tool: "screen_companies",
        args: {},
        summary: "screened",
        evidence: [],
        at: "t1",
      },
      { type: "assistant", text: "interim", at: "t2" },
      { type: "assistant", text: "final answer", at: "t3" },
    ],
    proposals: [],
    error: null,
  };

  it("strips context blocks and splits interim texts from the final answer", () => {
    const t = turnFromRunRecord(run);
    expect(t.question).toBe("top targets");
    expect(t.texts).toEqual(["interim"]);
    expect(t.final?.answer).toBe("final answer");
    expect(t.steps).toHaveLength(1);
    expect(t.status).toBe("done");
  });

  it("marks unfinished runs as interrupted", () => {
    const t = turnFromRunRecord({ ...run, status: "running" });
    expect(t.status).toBe("interrupted");
    expect(t.final).toBeUndefined();
  });
});

// ------------------------------------------------- designed-result helpers

describe("companyIdsFromEvidence", () => {
  it("dedupes stored company refs in first-seen order and caps the count", () => {
    const evidence: EvidenceRef[] = [
      ev({ kind: "company", label: "A", companyId: 1 }),
      ev({ kind: "score", label: "A score", companyId: 1 }),
      ev({ kind: "company", label: "B", companyId: 2 }),
      ev({ kind: "registry", label: "Live hit", registryKey: "NO:1" }), // not stored — no card
      ev({ kind: "alert", label: "Alert", companyId: 3 }), // alerts don't become cards
      ev({ kind: "company", label: "C", companyId: 4 }),
    ];
    expect(companyIdsFromEvidence(evidence)).toEqual([1, 2, 4]);
    expect(companyIdsFromEvidence(evidence, 2)).toEqual([1, 2]);
  });
});

describe("proposalDocumentId", () => {
  const base: ProposedAction = {
    id: "p1",
    tool: "generate_dossier",
    args: { companyId: 4 },
    summary: "Generate an acquisition dossier for Spilka",
    status: "executed",
    createdAt: "t",
    result: { summary: "Generated", data: { documentId: 9, live: false } },
  };

  it("returns the document id for executed dossier/letter proposals", () => {
    expect(proposalDocumentId(base)).toBe(9);
    expect(proposalDocumentId({ ...base, tool: "draft_owner_letter" })).toBe(9);
  });

  it("returns null for pending proposals, other tools and malformed results", () => {
    expect(proposalDocumentId({ ...base, status: "proposed" })).toBeNull();
    expect(proposalDocumentId({ ...base, tool: "add_to_pipeline" })).toBeNull();
    expect(proposalDocumentId({ ...base, result: { summary: "x" } })).toBeNull();
    expect(
      proposalDocumentId({ ...base, result: { summary: "x", data: { documentId: "9" } } }),
    ).toBeNull();
  });
});

describe("toolLabel", () => {
  it("humanizes any tool id, including unknown future tools", () => {
    expect(toolLabel("screen_companies")).toBe("Screen companies");
    expect(toolLabel("registry_search")).toBe("Registry search");
    expect(toolLabel("some-new-tool")).toBe("Some new tool");
  });
});

// -------------------------------------------------- phase lines (R-13)

const step = (partial: Partial<StepState> & Pick<StepState, "tool">): StepState => ({
  step: 1,
  args: {},
  evidence: [],
  done: false,
  ...partial,
});

const liveDisplay = (candidates: number, okSources: string[]): ToolDisplay => ({
  kind: "registry_candidates",
  title: "Live registry search",
  query: "q",
  candidates: Array.from({ length: candidates }, (_, i) => ({
    source: okSources[0] ?? "brreg",
    registryKey: `NO:${i}`,
    name: `Candidate ${i}`,
    country: "NO",
  })),
  sources: okSources.map((source) => ({ source, ok: true, count: 1 })),
});

describe("phaseLine", () => {
  it("speaks in the present progressive while a step runs", () => {
    expect(phaseLine(step({ tool: "screen_companies" }))).toBe(
      "Searching your company database…",
    );
    expect(phaseLine(step({ tool: "get_company_profile" }))).toBe(
      "Reading the company profile…",
    );
    expect(phaseLine(step({ tool: "list_alerts" }))).toBe("Checking your watchtower alerts…");
  });

  it("switches to past tense with the honest count once done", () => {
    expect(
      phaseLine(
        step({
          tool: "screen_companies",
          done: true,
          summary: "Screened companies: 14 matches, returned 14",
        }),
      ),
    ).toBe("Checked your database — 14 matches");
    expect(
      phaseLine(step({ tool: "screen_companies", done: true, summary: "1 match" })),
    ).toBe("Checked your database — 1 match");
    // No parseable count → no invented number.
    expect(phaseLine(step({ tool: "get_company_profile", done: true }))).toBe(
      "Read the company profile",
    );
  });

  it("names the registry for live tools from the countries argument", () => {
    expect(
      phaseLine(step({ tool: "registry_search", args: { name: "Spilka", countries: ["NO"] } })),
    ).toBe('Searching the Norwegian business registry for "Spilka"…');
    expect(
      phaseLine(step({ tool: "discover_companies", args: { countries: ["no", "FR"] } })),
    ).toBe(
      "Searching the Norwegian business registry and the French business registry live…",
    );
  });

  it("falls back to 'the public business registries' without a known country", () => {
    expect(phaseLine(step({ tool: "discover_companies" }))).toBe(
      "Searching the public business registries live…",
    );
    expect(
      phaseLine(step({ tool: "registry_search", args: { name: "X", countries: ["XX"] } })),
    ).toBe('Searching the public business registries for "X"…');
  });

  it("reports candidate counts for finished live steps from the display payload", () => {
    expect(
      phaseLine(
        step({
          tool: "discover_companies",
          done: true,
          args: { countries: ["NO"] },
          display: liveDisplay(5, ["brreg"]),
        }),
      ),
    ).toBe("Searched the Norwegian business registry — 5 candidates");
  });

  it("falls back to the humanized catalog label for unknown tools", () => {
    expect(phaseLine(step({ tool: "future_magic_tool" }))).toBe("Future magic tool…");
    expect(phaseLine(step({ tool: "future_magic_tool", done: true }))).toBe("Future magic tool");
  });
});

describe("executingPhrase", () => {
  it("maps confirmed actions to plain-language work phrases", () => {
    expect(executingPhrase("generate_dossier")).toBe("Writing the dossier…");
    expect(executingPhrase("ingest_companies")).toBe(
      "Ingesting and scoring against your buy-box…",
    );
    expect(executingPhrase("unknown_act")).toBe("Unknown act…");
  });
});

describe("currentPhase", () => {
  it("narrates the newest running step and flags live registry work", () => {
    const turn = {
      steps: [
        step({ tool: "screen_companies", done: true, summary: "3 matches" }),
        step({ tool: "discover_companies", args: { countries: ["NO"] } }),
      ],
    };
    const phase = currentPhase(turn);
    expect(phase.text).toBe("Searching the Norwegian business registry live…");
    expect(phase.live).toBe(true);
  });

  it("says Thinking before any step and Writing the answer after the last one", () => {
    expect(currentPhase({ steps: [] })).toEqual({ text: "Thinking…", live: false });
    expect(
      currentPhase({ steps: [step({ tool: "screen_companies", done: true })] }),
    ).toEqual({ text: "Writing the answer…", live: false });
  });
});

describe("formatElapsed", () => {
  it("formats seconds and minute rollover", () => {
    expect(formatElapsed(0)).toBe("0s");
    expect(formatElapsed(7.6)).toBe("7s");
    expect(formatElapsed(59)).toBe("59s");
    expect(formatElapsed(60)).toBe("1m 00s");
    expect(formatElapsed(125)).toBe("2m 05s");
    expect(formatElapsed(-3)).toBe("0s");
  });
});

// -------------------------------------------------- step grouping (R-13)

describe("groupSteps / groupLabel", () => {
  it("merges consecutive done read steps into one plain-language line", () => {
    const groups = groupSteps([
      step({ tool: "screen_companies", done: true, summary: "Screened: 14 matches" }),
      step({
        tool: "discover_companies",
        done: true,
        display: liveDisplay(5, ["brreg", "recherche-entreprises", "gleif"]),
      }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].live).toBe(true);
    expect(groupLabel(groups[0])).toBe(
      "Checked your database and searched 3 live registries — 14 matches, 5 candidates",
    );
  });

  it("keeps a running step as its own group with the running glyph state", () => {
    const groups = groupSteps([
      step({ tool: "screen_companies", done: true, summary: "3 matches" }),
      step({ tool: "get_company_profile" }),
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[0].done).toBe(true);
    expect(groups[1].done).toBe(false);
    expect(groupLabel(groups[1])).toBe("Reading the company profile…");
  });

  it("isolates errored steps and marks the line failed", () => {
    const groups = groupSteps([
      step({ tool: "screen_companies", done: true, summary: "3 matches" }),
      step({ tool: "registry_search", done: true, error: "connector down" }),
      step({ tool: "screen_companies", done: true, summary: "2 matches" }),
    ]);
    expect(groups).toHaveLength(3);
    expect(groups[1].error).toBe(true);
    expect(groupLabel(groups[1])).toContain("— failed");
  });

  it("excludes proposal-duplicate ACT steps from the default lines", () => {
    const groups = groupSteps([
      step({ tool: "screen_companies", done: true, summary: "3 matches" }),
      step({ tool: "add_to_pipeline", done: true, summary: "proposed" }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].steps[0].tool).toBe("screen_companies");
  });

  it("counts a live step without a display payload as one registry", () => {
    const groups = groupSteps([
      step({ tool: "screen_companies", done: true, summary: "2 matches" }),
      step({ tool: "registry_search", done: true }),
    ]);
    expect(groupLabel(groups[0])).toBe(
      "Checked your database and searched 1 live registry — 2 matches, 0 candidates",
    );
  });
});

// ---------------------------------------------------------- home suggestions

describe("homeSuggestions", () => {
  const empty: HomeStats = {
    companyCount: 0,
    unreadAlerts: 0,
    rankedCount: 0,
    enrichQueueCount: 0,
    pipelineCount: 0,
  };

  it("teaches research on an empty universe (first-run surface)", () => {
    const chips = homeSuggestions(empty);
    expect(chips.some((c) => c.id === "research-first")).toBe(true);
    // Nothing exists yet — no chips that would dead-end (U4).
    expect(chips.some((c) => c.id === "triage")).toBe(false);
    expect(chips.some((c) => c.id === "best-fit")).toBe(false);
  });

  it("seeds chips only from state that actually exists", () => {
    const chips = homeSuggestions({
      companyCount: 120,
      unreadAlerts: 3,
      rankedCount: 12,
      enrichQueueCount: 40,
      pipelineCount: 2,
      activeThesisName: "Nordic HVAC",
    });
    const ids = chips.map((c) => c.id);
    expect(ids).toContain("triage");
    expect(ids).toContain("best-fit");
      expect(chips.find((c) => c.id === "triage")?.label).toContain("3");
      expect(chips.find((c) => c.id === "best-fit")?.prompt).toContain("Nordic HVAC");
    // R-13: at most three chips — the greeting stays radically simple.
    expect(chips.length).toBeLessThanOrEqual(3);
  });

  it("keeps the open-ended research chip as a prefill, not an immediate send", () => {
    const chips = homeSuggestions({ ...empty, companyCount: 5 });
    const research = chips.find((c) => c.id === "research-new");
    expect(research?.send).toBe(false);
  });
});
