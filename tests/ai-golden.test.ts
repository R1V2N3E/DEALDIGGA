import path from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import type { DB } from "@/db";
import { computeDealScore } from "@/scoring";
import { extractFacts, factsForPrompt, scoreForPrompt } from "@/ai/context";
import { generateDossier, generateLetter } from "@/ai/features";
import {
  GOLDEN_AS_OF,
  goldenBuyBox,
  happyCompany,
  sparseCompany,
  trapCompany,
} from "./ai/golden/fixtures";

/**
 * Golden set for the deterministic AI paths (ai-quality-charter §4.1):
 * happy path, sparse-data path, and a trap case per feature. No live
 * registry or LLM calls — the in-memory DB has no API keys, so resolveAi
 * always returns the deterministic fallback.
 */

let db: DB;

beforeAll(() => {
  // Force the fallback provider even if the shell exports provider keys.
  delete process.env.OPENAI_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.DEALDIGGA_AI_PROVIDER;
  delete process.env.DEALSCOUT_AI_PROVIDER;
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  db = drizzle(sqlite, { schema }) as unknown as DB;
  migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
});

describe("factsForPrompt embeds the DealScoreResult shape", () => {
  it("serializes dimensions, DC, flags and evidence lines", () => {
    const score = computeDealScore(happyCompany, goldenBuyBox, GOLDEN_AS_OF);
    const payload = JSON.parse(factsForPrompt(extractFacts(happyCompany, GOLDEN_AS_OF), score));
    expect(payload.facts.name).toBe("Golden Rør AS");
    expect(payload.score.status).toBe(score.status);
    expect(payload.score.dataConfidence).toBe(score.dataConfidence);
    expect(payload.score.dimensions).toHaveLength(3);
    expect(payload.score.dimensions.map((d: { id: string }) => d.id)).toEqual(["aq", "cp", "so"]);
    // Evidence lines are grounded, human-readable factor citations.
    expect(payload.score.evidence.length).toBeGreaterThan(5);
    for (const line of payload.score.evidence as string[]) {
      expect(line).toMatch(/^(AQ|CP|SO) · .+: \d+\/100 — .+/);
    }
  });

  it("prompt-safe score view stays compact (no full evidence tree)", () => {
    const score = computeDealScore(happyCompany, goldenBuyBox, GOLDEN_AS_OF);
    const view = scoreForPrompt(score);
    expect(view).not.toHaveProperty("factors");
    expect(view.evidence.length).toBeLessThanOrEqual(14);
  });
});

describe("dossier golden set (deterministic fallback)", () => {
  it("happy path: grounded claims, valuation, succession framing, source citations", async () => {
    const score = computeDealScore(happyCompany, goldenBuyBox, GOLDEN_AS_OF);
    const doc = await generateDossier(db, happyCompany, score, goldenBuyBox);
    expect(doc.live).toBe(false);
    expect(doc.provider).toBe("fallback");
    const c = doc.content;
    // Expected claims, all present in the input:
    expect(c).toContain("# Golden Rør AS");
    expect(c).toContain("| 2024 |");
    expect(c).toContain("succession window");
    expect(c).toContain("Strongest close-probability evidence:");
    expect(c).toContain("Indicative valuation");
    expect(c).toContain("5.0×"); // thesis multiple, not an invented one
    expect(c).toContain("brreg"); // source citation
    expect(c).toContain(happyCompany.registryUrl as string);
  });

  it("sparse data: states what is missing, requests it, invents nothing", async () => {
    const score = computeDealScore(sparseCompany, goldenBuyBox, GOLDEN_AS_OF);
    const doc = await generateDossier(db, sparseCompany, score, goldenBuyBox);
    const c = doc.content;
    // Expected unknowns / refusals:
    expect(c).toContain("No financial data or estimation basis yet");
    expect(c).toContain("No officer data on record yet");
    expect(c).toContain("Financials unverified");
    // Must not fabricate a valuation or numbers it does not have:
    expect(c).not.toContain("Indicative valuation");
    expect(c).not.toMatch(/€\d/);
  });

  it("trap case: plausible-but-absent facts never appear", async () => {
    const score = computeDealScore(trapCompany, goldenBuyBox, GOLDEN_AS_OF);
    const doc = await generateDossier(db, trapCompany, score, goldenBuyBox);
    const c = doc.content.toLowerCase();
    // The input has no certifications, customers, patents or website —
    // a grounded dossier must not contain them.
    expect(c).not.toContain("iso 9001");
    expect(c).not.toContain("equinor");
    expect(c).not.toContain("patent");
    expect(c).not.toContain("www.");
    // Estimates must be labeled as such (charter §2.3 honesty rule).
    expect(doc.content).toContain("estimate");
    expect(doc.content).toContain("screening range, not diligence data");
  });
});

describe("letter golden set (deterministic fallback)", () => {
  it("happy path: personal, grounded, no scores, no owner age, compliance note", async () => {
    const score = computeDealScore(happyCompany, goldenBuyBox, GOLDEN_AS_OF);
    const doc = await generateLetter(db, happyCompany, score);
    const c = doc.content;
    expect(c).toContain("Golden Rør AS");
    expect(c).toContain("Subject:");
    expect(c).toContain("Trondheim"); // locality hook from input
    expect(c).toContain("Compliance note");
    // Charter: letters never reference scores, data scraping, or owner age.
    expect(c).not.toMatch(/DealScore|score|tier/i);
    expect(c).not.toMatch(/\b6[0-9]\b/); // no age leakage
    expect(c).not.toMatch(/scrap/i);
  });

  it("sparse data: still safe — no fabricated locality, age or team size", async () => {
    const doc = await generateLetter(db, sparseCompany, undefined);
    const c = doc.content;
    expect(c).toContain("Sparse Kloak ApS");
    expect(c).not.toMatch(/\d+ employees/);
    expect(c).not.toMatch(/\b(19|20)\d{2}\b/); // no invented years
  });
});
