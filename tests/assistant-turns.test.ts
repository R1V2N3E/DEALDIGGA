import { describe, expect, it } from "vitest";
import type { AgentEvent, AgentRunRecord, EvidenceRef, ProposedAction } from "@/ai/agent";
import {
  applyEvent,
  companyIdsFromEvidence,
  homeSuggestions,
  newTurn,
  proposalDocumentId,
  toolLabel,
  turnFromRunRecord,
  type HomeStats,
} from "@/lib/assistant-turns";

/**
 * R-10 chat-first pure logic: the shared turn model (fold AgentEvents into a
 * renderable turn, replay persisted runs), the designed-result helpers
 * (company cards from evidence, inline documents from executed proposals)
 * and the home suggestion chips. No React, no db, no network.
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
    // Caps at 4 chips so the greeting stays calm.
    expect(chips.length).toBeLessThanOrEqual(4);
  });

  it("keeps the open-ended research chip as a prefill, not an immediate send", () => {
    const chips = homeSuggestions({ ...empty, companyCount: 5 });
    const research = chips.find((c) => c.id === "research-new");
    expect(research?.send).toBe(false);
  });
});
