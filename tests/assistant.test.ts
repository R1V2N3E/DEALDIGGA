import { describe, expect, it } from "vitest";
import {
  assistantPrompts,
  composeAssistantQuestion,
  encodeAssistantEvent,
  isScreenTool,
  parseNdjsonChunk,
  screenerHrefFromScreenArgs,
  stripAssistantBlocks,
} from "@/lib/assistant";
import { parseScreenerParams } from "@/lib/screener-params";

/**
 * R-09 assistant helpers: question composition (page context + multi-turn
 * blocks), the ndjson stream protocol, and the screen-tool-args → screener
 * URL mapping (S6). Pure functions, no db, no network.
 */

// ---------------------------------------------------- question composition

describe("composeAssistantQuestion", () => {
  it("returns the bare message when nothing is attached", () => {
    expect(composeAssistantQuestion("  hello  ")).toBe("hello");
  });

  it("appends a delimited page-context block after the message", () => {
    const q = composeAssistantQuestion("what am I looking at?", {
      context: { route: "/companies/12", companyId: 12 },
    });
    const lines = q.split("\n");
    expect(lines[0]).toBe("what am I looking at?");
    expect(q).toContain("--- Page context");
    expect(q).toContain("route: /companies/12");
    expect(q).toContain("company id: 12");
    expect(q).toContain("--- End page context ---");
  });

  it("carries screener filter state and notes", () => {
    const q = composeAssistantQuestion("refine this", {
      context: { route: "/screener", screenerState: "country=NO&age=65p", note: "pipeline  board" },
    });
    expect(q).toContain("screener filters: country=NO&age=65p");
    expect(q).toContain("note: pipeline board"); // whitespace flattened
  });

  it("includes history as single lines, capped to the last 8 turns", () => {
    const history = Array.from({ length: 12 }, (_, i) => ({
      role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      text: `turn ${i}\nwith a newline`,
    }));
    const q = composeAssistantQuestion("follow-up", { history });
    expect(q).toContain("--- Conversation so far");
    expect(q).not.toContain("turn 3"); // trimmed away
    expect(q).toContain("User: turn 4 with a newline"); // flattened to one line
    expect(q).toContain("Assistant: turn 11 with a newline");
  });

  it("truncates oversize history entries", () => {
    const q = composeAssistantQuestion("x", {
      history: [{ role: "assistant", text: "y".repeat(2000) }],
    });
    const line = q.split("\n").find((l) => l.startsWith("Assistant:"))!;
    expect(line.length).toBeLessThanOrEqual(520);
    expect(line.endsWith("…")).toBe(true);
  });

  it("keeps action-intent messages line-parseable for the deterministic fallback", () => {
    // The fallback's intent regexes stop at line ends — the message line
    // must never bleed into the context block.
    const q = composeAssistantQuestion("Add Golden Rør AS to the pipeline", {
      context: { route: "/companies/12", companyId: 12 },
    });
    const messageLine = q.split("\n")[0];
    expect(messageLine).toBe("Add Golden Rør AS to the pipeline");
    expect(/\badd\s+(.+?)\s+to\s+(?:the\s+)?pipeline\b/i.exec(messageLine)?.[1]).toBe(
      "Golden Rør AS",
    );
  });
});

describe("stripAssistantBlocks", () => {
  it("recovers the user-visible message from a composed question", () => {
    const q = composeAssistantQuestion("show me Tier A", {
      context: { route: "/screener", screenerState: "tier=A" },
      history: [{ role: "user", text: "earlier" }],
    });
    expect(stripAssistantBlocks(q)).toBe("show me Tier A");
  });

  it("passes plain questions through unchanged", () => {
    expect(stripAssistantBlocks("plain question")).toBe("plain question");
  });
});

// ------------------------------------------------------------ ndjson codec

describe("ndjson stream protocol", () => {
  it("encodes one event per newline-terminated line", () => {
    expect(encodeAssistantEvent({ type: "text", text: "hi" })).toBe(
      '{"type":"text","text":"hi"}\n',
    );
  });

  it("parses complete lines and buffers the partial tail", () => {
    const a = parseNdjsonChunk("", '{"n":1}\n{"n":');
    expect(a.events).toEqual([{ n: 1 }]);
    expect(a.rest).toBe('{"n":');
    const b = parseNdjsonChunk(a.rest, "2}\n");
    expect(b.events).toEqual([{ n: 2 }]);
    expect(b.rest).toBe("");
  });

  it("skips malformed and blank lines without failing", () => {
    const { events, rest } = parseNdjsonChunk("", 'not json\n\n{"ok":true}\n');
    expect(events).toEqual([{ ok: true }]);
    expect(rest).toBe("");
  });
});

// ------------------------------------------------- screen args → URL state

describe("screenerHrefFromScreenArgs", () => {
  it("maps the agent's screen_companies args onto the S6 URL contract", () => {
    const href = screenerHrefFromScreenArgs({
      countries: ["no", "FR"],
      sectors: ["43"],
      statuses: ["ranked"],
      tiers: ["a"],
      scoreMin: 60,
      dcMin: 0.35,
      profitBands: ["500k-1m"],
      ownerAgeBands: ["65p"],
      empBands: ["10-24"],
      sort: "ownerAge",
      dir: "asc",
      thesisId: 3,
      limit: 15, // agent-only knob, must not leak into the URL
    });
    expect(href).not.toBeNull();
    expect(href!.startsWith("/screener?")).toBe(true);
    const state = parseScreenerParams(new URLSearchParams(href!.split("?")[1]));
    expect(state.countries).toEqual(["NO", "FR"]);
    expect(state.sectors).toEqual(["43"]);
    expect(state.statuses).toEqual(["ranked"]);
    expect(state.tiers).toEqual(["A"]);
    expect(state.scoreMin).toBe(60);
    expect(state.dcMin).toBe(0.35);
    expect(state.profitBands).toEqual(["500k-1m"]);
    expect(state.ownerAgeBands).toEqual(["65p"]);
    expect(state.empBands).toEqual(["10-24"]);
    expect(state.sort).toBe("ownerAge");
    expect(state.dir).toBe("asc");
    expect(state.thesis).toBe(3);
    expect(href).not.toContain("limit");
  });

  it("drops malformed values instead of producing a broken URL", () => {
    const href = screenerHrefFromScreenArgs({
      countries: ["NORWAY", "NO", 42],
      sectors: ["4321", "43"],
      tiers: ["Z"],
      profitBands: ["nonsense"],
      sort: "not-a-sort",
      dir: "sideways",
    });
    const state = parseScreenerParams(new URLSearchParams(href!.split("?")[1]));
    expect(state.countries).toEqual(["NO"]);
    expect(state.sectors).toEqual(["43"]);
    expect(state.tiers).toEqual([]);
    expect(state.profitBands).toEqual([]);
    expect(state.sort).toBe("dealScore");
    expect(state.dir).toBe("desc");
  });

  it("returns null when the args carry nothing the screener can use", () => {
    expect(screenerHrefFromScreenArgs({})).toBeNull();
    expect(screenerHrefFromScreenArgs({ limit: 10 })).toBeNull();
  });

  it("identifies the screen tool for the apply affordance", () => {
    expect(isScreenTool("screen_companies")).toBe(true);
    expect(isScreenTool("search_companies")).toBe(false);
  });
});

// ------------------------------------------------------------ seed prompts

describe("assistantPrompts", () => {
  it("leads score/summary prompts with the company name (fallback keyword pathing)", () => {
    expect(assistantPrompts.explainScore("Spilka Industri AS").startsWith("Spilka Industri AS")).toBe(true);
    expect(assistantPrompts.summarizeCompany("Spilka Industri AS").startsWith("Spilka Industri AS")).toBe(true);
  });

  it("phrases the letter prompt to match the fallback's draft-letter intent", () => {
    const p = assistantPrompts.draftOwnerLetter("Golden Rør AS");
    expect(/\bdraft\b/i.test(p)).toBe(true);
    expect(/\bletter\s+for\s+Golden Rør AS$/i.test(p)).toBe(true);
  });
});
