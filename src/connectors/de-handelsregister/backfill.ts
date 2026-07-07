import { and, eq, like } from "drizzle-orm";
import type { DB } from "@/db";
import { schema } from "@/db";
import { isNameSafeForEntityMatch, normalizeCompanyName } from "@/lib/entity-match";
import { persistCompany } from "../persist";
import { budgetRemaining, PortalBlockedError, PortalBudgetError } from "./budget";
import { parseRegisterId, parseSiXml, type PortalHit } from "./parse";
import { siToNormalized } from "./normalize";
import { portalLookup } from "./portal";

/**
 * Priority backfill (P3-02b): the GLEIF-only German stub companies
 * (registryKey "LEI:…", country DE, DataConfidence ~0.04) get matched to
 * their Handelsregister entries and enriched from the SI extract.
 *
 * Matching is conservative per src/lib/entity-match.ts: the GLEIF
 * `registeredAs` register number scopes the search, then the hit must agree
 * on normalized name (exact equality) and not contradict on city. Ambiguity
 * or disagreement = refusal, reported honestly — a wrong merge poisons
 * scores and provenance.
 *
 * On a confident match the stub's registryKey is upgraded LEI:… -> DE:… (the
 * issuing register becomes the primary key; the LEI stays as a field), then
 * the SI-derived record is persisted into the same row.
 *
 * Austrian GLEIF stubs are NOT touched: the memo's portal covers the German
 * Handelsregister only (docs/german-registry-access.md).
 */

export interface BackfillSkip {
  registryKey: string;
  name: string;
  reason: string;
}

export interface BackfillMatchResult {
  companyId: number;
  name: string;
  fromKey: string;
  toKey: string;
  officers: number;
}

export interface BackfillReport {
  candidates: number;
  attempted: number;
  matched: BackfillMatchResult[];
  skipped: BackfillSkip[];
  warnings: string[];
  /** True when the run stopped early on the hourly budget. */
  budgetExhausted: boolean;
}

/**
 * City agreement for the contradiction guard: exact equality, or one value
 * extends the other at a word boundary. German sources routinely append the
 * Ortsteil ("Buttstädt" vs "Buttstädt OT Kleinbrembach") or region suffixes;
 * a boundary-anchored prefix is the same place, not a contradiction. The
 * register number + exact normalized-name equality carry the match itself.
 */
function cityAgrees(a: string, b: string): boolean {
  const x = a.trim().toLowerCase();
  const y = b.trim().toLowerCase();
  if (x === y) return true;
  const [shorter, longer] = x.length <= y.length ? [x, y] : [y, x];
  return longer.startsWith(shorter) && /[\s,(/-]/.test(longer.charAt(shorter.length));
}

/**
 * Pure matcher: choose the one hit that can be attributed to the stub, or
 * refuse with a reason. Exported for tests.
 */
export function chooseBackfillMatch(
  stub: { name: string; city?: string | null },
  hits: PortalHit[],
): { index: number } | { refused: string } {
  if (hits.length === 0) return { refused: "no portal hits for register number" };

  const wanted = normalizeCompanyName(stub.name);
  if (!isNameSafeForEntityMatch(wanted)) {
    return { refused: `name too generic for safe matching ("${stub.name}")` };
  }

  const nameMatches = hits
    .map((hit, index) => ({ hit, index }))
    .filter(({ hit }) => normalizeCompanyName(hit.name) === wanted);

  if (nameMatches.length === 0) return { refused: "no hit agrees on normalized name" };

  let candidates = nameMatches;
  if (nameMatches.length > 1) {
    const city = stub.city?.trim();
    if (!city) return { refused: `ambiguous: ${nameMatches.length} hits share the name, no city to disambiguate` };
    candidates = nameMatches.filter(({ hit }) => hit.city && cityAgrees(hit.city, city));
    if (candidates.length !== 1) {
      return { refused: `ambiguous: ${nameMatches.length} name matches, city resolves to ${candidates.length}` };
    }
  }

  const { hit, index } = candidates[0];
  if (stub.city && hit.city && !cityAgrees(hit.city, stub.city)) {
    return { refused: `city mismatch: registry says "${hit.city}", GLEIF says "${stub.city}"` };
  }
  if (!hit.siLinkId) return { refused: "matched hit offers no SI document" };
  return { index };
}

/** Keep this many budget units in reserve so a run never rams the cap. */
const BUDGET_RESERVE = 5;

export interface BackfillOptions {
  /** Max stubs given a live portal lookup this run (each costs ~3–4 requests). */
  limit?: number;
}

/** German GLEIF-only stubs, oldest first (stable order across resumed runs). */
export function findGermanGleifStubs(db: DB) {
  return db
    .select()
    .from(schema.companies)
    .where(and(like(schema.companies.registryKey, "LEI:%"), eq(schema.companies.country, "DE")))
    .orderBy(schema.companies.id)
    .all();
}

export async function backfillGermanStubs(db: DB, opts: BackfillOptions = {}): Promise<BackfillReport> {
  const stubs = findGermanGleifStubs(db);
  const report: BackfillReport = {
    candidates: stubs.length,
    attempted: 0,
    matched: [],
    skipped: [],
    warnings: [],
    budgetExhausted: false,
  };

  const batch = stubs.slice(0, opts.limit ?? stubs.length);
  for (const stub of batch) {
    const reg = parseRegisterId(stub.registryId);
    if (!reg) {
      report.skipped.push({
        registryKey: stub.registryKey,
        name: stub.name,
        reason: `no parsable register id in GLEIF registeredAs ("${stub.registryId ?? ""}")`,
      });
      continue;
    }

    if (budgetRemaining() < BUDGET_RESERVE) {
      report.budgetExhausted = true;
      report.skipped.push({
        registryKey: stub.registryKey,
        name: stub.name,
        reason: "hourly portal budget exhausted — re-run later",
      });
      continue;
    }

    report.attempted++;
    let refusal: string | undefined;
    try {
      const lookup = await portalLookup(
        {
          registerType: reg.registerType,
          // Suffixed numbers ("2145 RD", former-court markers) search by the
          // numeric part; the hit list still shows the full designation.
          registerNumber: reg.registerNumber.replace(/[A-ZÄÖÜ]+$/, ""),
          resultsPerPage: 25,
        },
        (hits) => {
          const choice = chooseBackfillMatch({ name: stub.name, city: stub.city }, hits);
          if ("refused" in choice) {
            refusal = choice.refused;
            return [];
          }
          return [choice.index];
        },
      );
      report.warnings.push(...lookup.warnings);

      if (refusal !== undefined) {
        report.skipped.push({ registryKey: stub.registryKey, name: stub.name, reason: refusal });
        continue;
      }
      const [entry] = [...lookup.siByHit.entries()];
      if (!entry) {
        report.skipped.push({
          registryKey: stub.registryKey,
          name: stub.name,
          reason: "SI download failed (see warnings)",
        });
        continue;
      }
      const [hitIndex, xml] = entry;
      const hit = lookup.hits[hitIndex];

      const si = parseSiXml(xml);
      const nc = si ? siToNormalized(si, { hit, fetchedAt: lookup.fetchedAt }) : null;
      if (!si || !nc) {
        report.skipped.push({
          registryKey: stub.registryKey,
          name: stub.name,
          reason: "SI response not parsable as XJustiz register extract",
        });
        continue;
      }
      // Identity guard: the SI must be about the register entry we asked for.
      // XJustiz carries the bare number; hit designations may append a
      // former-court suffix ("2145 RD") — compare on the numeric part.
      if (si.registerNumber && si.registerNumber !== hit.registerNumber.replace(/[A-ZÄÖÜ]+$/, "")) {
        report.skipped.push({
          registryKey: stub.registryKey,
          name: stub.name,
          reason: `SI identity mismatch (asked ${hit.registerNumber}, got ${si.registerNumber})`,
        });
        continue;
      }

      // Upgrade the stub's key to the issuing register, then merge by key.
      const clash = db
        .select({ id: schema.companies.id })
        .from(schema.companies)
        .where(eq(schema.companies.registryKey, nc.registryKey))
        .get();
      if (clash && clash.id !== stub.id) {
        persistCompany(db, nc); // keep the register row fresh either way
        report.skipped.push({
          registryKey: stub.registryKey,
          name: stub.name,
          reason: `register row ${nc.registryKey} already exists separately — needs manual merge`,
        });
        continue;
      }
      db.update(schema.companies)
        .set({ registryKey: nc.registryKey })
        .where(eq(schema.companies.id, stub.id))
        .run();
      const persisted = persistCompany(db, nc);
      report.matched.push({
        companyId: persisted.companyId,
        name: nc.name.value,
        fromKey: stub.registryKey,
        toKey: nc.registryKey,
        officers: nc.officers?.list.length ?? 0,
      });
    } catch (err) {
      if (err instanceof PortalBudgetError) {
        report.budgetExhausted = true;
        report.skipped.push({
          registryKey: stub.registryKey,
          name: stub.name,
          reason: "hourly portal budget exhausted — re-run later",
        });
        continue;
      }
      if (err instanceof PortalBlockedError) {
        // Existential: stop the whole run, surface loudly, never retry around.
        report.warnings.push(err.message);
        report.skipped.push({ registryKey: stub.registryKey, name: stub.name, reason: err.message });
        break;
      }
      const msg = err instanceof Error ? err.message : String(err);
      report.skipped.push({ registryKey: stub.registryKey, name: stub.name, reason: msg });
    }
  }

  return report;
}
