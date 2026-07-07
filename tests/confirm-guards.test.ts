import { describe, expect, it } from "vitest";
import { PIPELINE_STAGES } from "@/db/schema";
import {
  STAGE_LABELS,
  STAGE_ORDER,
  stageChangeGuard,
  stageReasonNote,
} from "@/lib/pipeline-stages";
import { affectsScoring, type ThesisPayload } from "@/lib/thesis-payload";

/** Confirmation-matrix logic (ux charter §1.2, R-02). */

describe("stage list", () => {
  it("mirrors the canonical db stage order (drift guard)", () => {
    expect([...STAGE_ORDER]).toEqual([...PIPELINE_STAGES]);
  });

  it("labels every stage", () => {
    for (const s of STAGE_ORDER) expect(STAGE_LABELS[s]).toBeTruthy();
  });
});

describe("stageChangeGuard", () => {
  it("is silent for no-ops and early forward moves (up to contacted)", () => {
    expect(stageChangeGuard("identified", "identified").kind).toBe("none");
    expect(stageChangeGuard("identified", "researched").kind).toBe("none");
    expect(stageChangeGuard("identified", "contacted").kind).toBe("none");
    expect(stageChangeGuard("researched", "contacted").kind).toBe("none");
  });

  it("confirms any forward move past contacted", () => {
    expect(stageChangeGuard("contacted", "in_dialogue").kind).toBe("confirm");
    expect(stageChangeGuard("identified", "loi").kind).toBe("confirm");
    expect(stageChangeGuard("in_dialogue", "diligence").kind).toBe("confirm");
    expect(stageChangeGuard("diligence", "closed").kind).toBe("confirm");
  });

  it("requires a stored reason for passing and for any regression", () => {
    expect(stageChangeGuard("identified", "passed").kind).toBe("confirm-reason");
    expect(stageChangeGuard("diligence", "passed").kind).toBe("confirm-reason");
    expect(stageChangeGuard("in_dialogue", "researched").kind).toBe("confirm-reason");
    expect(stageChangeGuard("loi", "contacted").kind).toBe("confirm-reason");
    // Reopening a passed or closed deal is a regression by order — reason too.
    expect(stageChangeGuard("passed", "identified").kind).toBe("confirm-reason");
    expect(stageChangeGuard("closed", "diligence").kind).toBe("confirm-reason");
  });

  it("falls back to a plain confirm on unknown stages", () => {
    expect(stageChangeGuard("identified", "bogus").kind).toBe("confirm");
    expect(stageChangeGuard("bogus", "loi").kind).toBe("confirm");
  });
});

describe("stageReasonNote", () => {
  it("stores the target stage, date and trimmed reason", () => {
    expect(stageReasonNote("passed", "  owner not selling ", "2026-07-07T05:00:00.000Z")).toBe(
      "[→ Passed · 2026-07-07] owner not selling",
    );
  });

  it("keeps unknown stages readable", () => {
    expect(stageReasonNote("weird", "x", "2026-07-07T05:00:00.000Z")).toBe(
      "[→ weird · 2026-07-07] x",
    );
  });
});

describe("affectsScoring (thesis weight/gate edits)", () => {
  const base: ThesisPayload = {
    name: "DACH industrials",
    description: "note",
    countries: ["DE", "NO"],
    naceCodes: ["25", "43.22"],
    keywords: ["heizung"],
    employeesMin: 10,
    employeesMax: 250,
    profitMinEur: 300_000,
    profitMaxEur: 10_000_000,
    minCompanyAgeYears: 10,
    ownerAgeMin: 55,
    maxMultiple: 5,
    weights: { aq: 0.4, cp: 0.3, so: 0.3 },
  };

  it("ignores cosmetic edits (name/description)", () => {
    expect(affectsScoring(base, { ...base, name: "Renamed", description: "other" })).toBe(false);
  });

  it("treats reordered lists as equal (set semantics)", () => {
    expect(affectsScoring(base, { ...base, countries: ["NO", "DE"] })).toBe(false);
    expect(affectsScoring(base, { ...base, naceCodes: ["43.22", "25"] })).toBe(false);
  });

  it("flags gate, threshold and scope changes", () => {
    expect(affectsScoring(base, { ...base, countries: ["DE"] })).toBe(true);
    expect(affectsScoring(base, { ...base, naceCodes: ["25"] })).toBe(true);
    expect(affectsScoring(base, { ...base, keywords: ["heizung", "plomberie"] })).toBe(true);
    expect(affectsScoring(base, { ...base, employeesMin: 20 })).toBe(true);
    expect(affectsScoring(base, { ...base, profitMaxEur: null })).toBe(true);
    expect(affectsScoring(base, { ...base, ownerAgeMin: 60 })).toBe(true);
    expect(affectsScoring(base, { ...base, maxMultiple: 4.5 })).toBe(true);
  });

  it("flags dimension weight changes and tolerates float noise", () => {
    expect(affectsScoring(base, { ...base, weights: { aq: 0.5, cp: 0.25, so: 0.25 } })).toBe(true);
    expect(
      affectsScoring(base, { ...base, weights: { aq: 0.4 + 1e-12, cp: 0.3, so: 0.3 } }),
    ).toBe(false);
  });

  it("treats null and undefined thresholds as the same (both = open)", () => {
    expect(
      affectsScoring(
        { ...base, minCompanyAgeYears: null },
        { ...base, minCompanyAgeYears: undefined },
      ),
    ).toBe(false);
  });
});
