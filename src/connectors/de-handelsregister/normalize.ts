import type { NormalizedCompany, Officer, Provenance } from "@/lib/types";
import { COURTS, LEGAL_FORM_LABELS } from "./codes";
import type { ParsedSi, PortalHit } from "./parse";

/**
 * ParsedSi -> NormalizedCompany with per-field provenance.
 *
 * registryKey: "DE:<courtCode>:<registerType><number>", e.g.
 * "DE:R3306:HRB45250" — register number + court is the priority-1 entity key
 * (register numbers repeat across courts, so the court is part of the key).
 *
 * Provenance ref follows the memo format: "<type> <nr>, Amtsgericht <court>
 * — SI, www.handelsregister.de" (record locator; the portal has no stable
 * per-entity URL).
 */

export function registryKeyFor(courtCode: string, registerType: string, registerNumber: string): string {
  return `DE:${courtCode}:${registerType}${registerNumber}`;
}

export function registerRef(courtCode: string, registerType: string, registerNumber: string): string {
  const court = COURTS[courtCode];
  // Unknown codes (SI senders outside the captured dropdown list, e.g.
  // "B8534" observed live) are shown as codes — never dressed up as a name.
  const courtLabel = court ? `Amtsgericht ${court}` : `Registergericht ${courtCode}`;
  return `${registerType} ${registerNumber}, ${courtLabel} — SI, www.handelsregister.de`;
}

/** Deep link for the operator: UReg search over the register designation. */
function registryUrlFor(registerType: string, registerNumber: string): string {
  return `https://www.unternehmensregister.de/ureg/result.html?submitaction=language&language=en&searchRegisterNumber=${encodeURIComponent(
    `${registerType} ${registerNumber}`,
  )}`;
}

export interface SiContext {
  /** Hit-list fallbacks when the SI omits registration parts (conservative). */
  hit?: Pick<PortalHit, "courtCode" | "registerType" | "registerNumber">;
  fetchedAt?: string;
}

/**
 * Build the NormalizedCompany from a parsed SI extract. Returns null when the
 * registration identity (court + type + number) cannot be established — we
 * never persist a German company without its priority-1 key.
 */
export function siToNormalized(si: ParsedSi, ctx: SiContext = {}): NormalizedCompany | null {
  // SI documents sometimes carry a branch-suffixed sender court ("Y1206V"
  // observed live for Jena) — prefer the canonical dropdown code from the hit
  // list whenever the SI's code is not in the known table.
  const siCourt = si.courtCode && COURTS[si.courtCode] ? si.courtCode : undefined;
  const hitCourt = ctx.hit?.courtCode && COURTS[ctx.hit.courtCode] ? ctx.hit.courtCode : undefined;
  const courtCode = siCourt ?? hitCourt ?? si.courtCode ?? ctx.hit?.courtCode;
  const registerType = si.registerType ?? ctx.hit?.registerType;
  const registerNumber = si.registerNumber ?? ctx.hit?.registerNumber;
  if (!courtCode || !registerType || !registerNumber || !si.name) return null;

  const prov: Provenance = {
    source: "de-handelsregister",
    ref: registerRef(courtCode, registerType, registerNumber),
    fetchedAt: ctx.fetchedAt ?? new Date().toISOString(),
    method: "structured_parse",
  };

  const officers: Officer[] = si.officers.map((o) => ({
    name: o.name,
    role: o.role,
    roleCode: o.roleCode,
    birthYear: o.birthYear,
    active: true, // the SI carries the current register state
  }));

  const court = COURTS[courtCode];
  return {
    registryKey: registryKeyFor(courtCode, registerType, registerNumber),
    country: "DE",
    name: { value: si.name, prov },
    registryId: {
      value: `${registerType} ${registerNumber} (${court ? `Amtsgericht ${court}` : `Registergericht ${courtCode}`})`,
      prov,
    },
    legalForm: si.legalFormCode
      ? { value: LEGAL_FORM_LABELS[si.legalFormCode] ?? si.legalFormCode, prov }
      : undefined,
    status: si.status !== "unknown" ? { value: si.status, prov } : undefined,
    address:
      si.address || si.seatCity
        ? {
            value: {
              line: si.address
                ? [si.address.street, si.address.houseNumber].filter(Boolean).join(" ") || undefined
                : undefined,
              postalCode: si.address?.postalCode,
              city: si.address?.city ?? si.seatCity,
            },
            prov,
          }
        : undefined,
    incorporated: si.foundingDate ? { value: si.foundingDate, prov } : undefined,
    description: si.purpose ? { value: si.purpose, prov } : undefined,
    officers: officers.length > 0 ? { list: officers, prov } : undefined,
    // No financials / employees / industry: the register does not carry them
    // (memo §3) — the estimation ladder and honest-absence UI handle it.
    registryUrl: registryUrlFor(registerType, registerNumber),
  };
}

/**
 * Minimal stub from a hit-list row alone (no SI spent). Carries identity +
 * seat; status only when the hit list explicitly says "gelöscht" — "aktuell"
 * means "current entry", not "active company", so it is NOT mapped.
 */
export function hitToNormalized(hit: PortalHit, fetchedAt?: string): NormalizedCompany | null {
  if (!hit.courtCode) return null;
  const prov: Provenance = {
    source: "de-handelsregister",
    ref: `${hit.registerType} ${hit.registerNumber}, Amtsgericht ${hit.court} — Trefferliste, www.handelsregister.de`,
    fetchedAt: fetchedAt ?? new Date().toISOString(),
    method: "structured_parse",
  };
  return {
    registryKey: registryKeyFor(hit.courtCode, hit.registerType, hit.registerNumber),
    country: "DE",
    name: { value: hit.name, prov },
    registryId: {
      value: `${hit.registerType} ${hit.registerNumber} (Amtsgericht ${hit.court})`,
      prov,
    },
    status:
      hit.statusText?.toLowerCase().includes("gelöscht") === true
        ? { value: "inactive", prov }
        : undefined,
    address: hit.city ? { value: { city: hit.city }, prov } : undefined,
    registryUrl: registryUrlFor(hit.registerType, hit.registerNumber),
  };
}
