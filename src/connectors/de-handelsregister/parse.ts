import { XMLParser } from "fast-xml-parser";
import {
  COURT_CODE_BY_NAME,
  DISSOLUTION_ROLE_CODES,
  INSOLVENCY_ROLE_CODES,
  ROLE_LABELS,
  STATUS_CODES,
  isRegisterType,
  type RegisterType,
} from "./codes";

/**
 * Parsers for the two Registerportal payloads:
 *  - the JSF search-results page (HTML) -> hit list + conversation state
 *  - the SI download (XJustiz `nachricht.reg.0400003` XML) -> register extract
 *
 * Parsing is conservative per the connector skill: unknown elements and codes
 * are ignored, nothing is guessed. Missing data stays undefined.
 */

// ------------------------------------------------------------ results page

export interface PortalHit {
  /** Amtsgericht display name, e.g. "Köln". */
  court: string;
  /** XJustiz court code when the court name maps cleanly (e.g. "R3306"). */
  courtCode?: string;
  registerType: RegisterType;
  /** Normalized register number, internal spaces removed (e.g. "45250"). */
  registerNumber: string;
  name: string;
  city?: string;
  /** Raw hit-list status ("aktuell" | "gelöscht" | ...). */
  statusText?: string;
  /** JSF commandlink id for the SI download; absent when SI is not offered. */
  siLinkId?: string;
}

export interface ParsedResultsPage {
  viewState: string;
  /** ergebnissForm action path, e.g. "/rp_web/sucheErgebnisse/welcome.xhtml?cid=1". */
  formAction: string;
  hits: PortalHit[];
}

const REGISTER_LINE_RE =
  /Amtsgericht\s+(.+?)\s+(HRA|HRB|GnR|PR|VR|GsR)\s+([0-9]+(?:\s*[A-ZÄÖÜ]{1,3})?)/;

function stripTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Parse the JSF results page. Returns null when the page is not a results page. */
export function parseResultsPage(html: string): ParsedResultsPage | null {
  const vs = html.match(/name="javax\.faces\.ViewState"[^>]*value="([^"]+)"/);
  const form = html.match(/<form id="ergebnissForm"[^>]*action="([^"]+)"/);
  if (!vs || !form) return null;

  const hits: PortalHit[] = [];
  // Row segments: from each data-ri anchor to the next (rows contain nested
  // tables, so tag-level splitting is more robust than <tr> matching).
  const anchors = [...html.matchAll(/data-ri="(\d+)"/g)];
  for (let i = 0; i < anchors.length; i++) {
    const start = anchors[i].index ?? 0;
    const end = i + 1 < anchors.length ? anchors[i + 1].index ?? html.length : html.length;
    const seg = html.slice(start, end);

    const regLineHtml = seg.match(/<span class="fontWeightBold">([^<]*)<\/span>/);
    const regLine = regLineHtml ? stripTags(regLineHtml[1]).match(REGISTER_LINE_RE) : null;
    const nameM = seg.match(/<span class="marginLeft20">([^<]*)<\/span>/);
    if (!regLine || !nameM) continue; // not a recognizable hit row — skip, never guess
    const [, court, regType, rawNumber] = regLine;
    if (!isRegisterType(regType)) continue;

    const cityM = seg.match(/sitzSuchErgebnisse"><span class="verticalText\s*">([^<]*)<\/span>/);
    const statusM = seg.match(/<span class="verticalText">([^<]*)<\/span>/);
    // The SI download commandlink: <a id="..."><span ...>SI</span></a>
    const siM = seg.match(/<a id="([^"]+)"[^>]*>(?:<[^>]+>)*<span[^>]*>SI<\/span><\/a>/);

    hits.push({
      court: court.trim(),
      courtCode: COURT_CODE_BY_NAME[court.trim().toLowerCase()],
      registerType: regType,
      registerNumber: rawNumber.replace(/\s+/g, ""),
      name: stripTags(nameM[1]),
      city: cityM ? stripTags(cityM[1]) || undefined : undefined,
      statusText: statusM ? stripTags(statusM[1]) || undefined : undefined,
      siLinkId: siM ? siM[1] : undefined,
    });
  }

  return { viewState: vs[1], formAction: form[1], hits };
}

/** ViewState + form action of the advanced-search page ("form"). */
export function parseSearchPage(html: string): { viewState: string; formAction: string } | null {
  const vs = html.match(/name="javax\.faces\.ViewState"[^>]*value="([^"]+)"/);
  const form = html.match(/<form id="form"[^>]*action="([^"]+)"/);
  if (!vs || !form) return null;
  return { viewState: vs[1], formAction: form[1] };
}

/**
 * Captcha / block detection (memo: stop-and-flag, never work around). The
 * portal has no documented captcha today; we still refuse on obvious
 * challenge markers rather than misparse an interstitial as an empty result.
 */
export function looksBlocked(html: string): string | null {
  const lower = html.slice(0, 20000).toLowerCase();
  if (lower.includes("captcha")) return "captcha challenge";
  if (lower.includes("zugriff verweigert") || lower.includes("access denied")) return "access denied page";
  if (lower.includes("zu viele anfragen") || lower.includes("too many requests")) return "rate-limit page";
  return null;
}

// ------------------------------------------------------------ registry ids

export interface ParsedRegisterId {
  registerType: RegisterType;
  registerNumber: string;
}

/**
 * Parse a register designation string as found in GLEIF `registeredAs`
 * (e.g. "HRB 107565", "HRB107565 ", "HRA 12345 B"). Returns null when no
 * unambiguous register type + number is present.
 */
export function parseRegisterId(raw: string | undefined | null): ParsedRegisterId | null {
  if (!raw) return null;
  const m = raw
    .toUpperCase()
    .match(/\b(HRA|HRB|GNR|PR|VR|GSR)\s*[.:-]?\s*([0-9]+(?:\s*[A-Z]{1,3})?)\b/);
  if (!m) return null;
  const typeMap: Record<string, RegisterType> = {
    HRA: "HRA",
    HRB: "HRB",
    GNR: "GnR",
    PR: "PR",
    VR: "VR",
    GSR: "GsR",
  };
  const registerType = typeMap[m[1]];
  if (!registerType) return null;
  return { registerType, registerNumber: m[2].replace(/\s+/g, "") };
}

// ------------------------------------------------------------ SI (XJustiz)

export interface SiOfficer {
  name: string;
  role: string;
  roleCode: string;
  birthYear?: number;
  /** Officer city (kept for display context, not persisted as address). */
  city?: string;
}

/** Structured register extract parsed from one SI XJustiz document. */
export interface ParsedSi {
  courtCode?: string;
  registerType?: RegisterType;
  registerNumber?: string;
  name?: string;
  /** xunternehmen rechtsformen code, e.g. "221110". */
  legalFormCode?: string;
  seatCity?: string;
  address?: { street?: string; houseNumber?: string; postalCode?: string; city?: string };
  /** Business purpose (Gegenstand) — feeds description / later classification. */
  purpose?: string;
  officers: SiOfficer[];
  /** From reg.status-rechtstraeger when the extract carries it. */
  statusCode?: string;
  /** Derived: active | inactive | unknown (status code > roles > entry texts). */
  status: "active" | "inactive" | "unknown";
  /** Earliest Gesellschaftsvertrag/Satzung date found in entry texts (ISO). */
  foundingDate?: string;
  /** ISO date of the latest register entry (letzteEintragung). */
  lastEntryDate?: string;
  entryCount?: number;
}

type XNode = Record<string, unknown>;

function asArray<T>(v: T | T[] | undefined): T[] {
  if (v === undefined || v === null) return [];
  return Array.isArray(v) ? v : [v];
}

function node(v: unknown): XNode | undefined {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as XNode) : undefined;
}

function text(v: unknown): string | undefined {
  if (typeof v === "string") {
    const t = v.trim();
    return t.length > 0 ? t : undefined;
  }
  if (typeof v === "number") return String(v);
  // <code>X</code> inside a code-list wrapper parses to { code: "X" }.
  const n = node(v);
  if (n && typeof n["#text"] === "string") return (n["#text"] as string).trim() || undefined;
  return undefined;
}

/** Read a nested code value: wrapper -> { code: "R3306" }. */
function codeOf(v: unknown): string | undefined {
  const n = node(v);
  return n ? text(n.code) : undefined;
}

const GERMAN_DATE_RE = /\b(\d{1,2})\.(\d{1,2})\.(\d{4})\b/;

function germanDateToIso(m: RegExpMatchArray): string {
  const [, d, mo, y] = m;
  return `${y}-${mo.padStart(2, "0")}-${d.padStart(2, "0")}`;
}

/**
 * Parse an SI download (XJustiz nachricht.reg.0400003). Returns null when the
 * payload is not a recognizable XJustiz register message (e.g. an HTML error
 * page returned in place of the XML).
 */
export function parseSiXml(xml: string): ParsedSi | null {
  if (!xml.includes("nachricht.reg")) return null;
  let root: XNode;
  try {
    const parsed = new XMLParser({
      ignoreAttributes: true,
      removeNSPrefix: true,
      parseTagValue: false,
      isArray: (name) => ["beteiligung", "rolle", "eintragungstext"].includes(name),
    }).parse(xml) as XNode;
    const messageKey = Object.keys(parsed).find((k) => k.startsWith("nachricht.reg"));
    if (!messageKey) return null;
    root = node(parsed[messageKey]) ?? {};
  } catch {
    return null;
  }

  const out: ParsedSi = { officers: [], status: "unknown" };

  // --- registration (court + register type + number) ---
  const instanzdaten = node(node(node(root.grunddaten)?.verfahrensdaten)?.instanzdaten);
  out.courtCode =
    codeOf(node(instanzdaten?.auswahl_instanzbehoerde)?.gericht) ??
    codeOf(
      node(
        node(node(node(root.nachrichtenkopf)?.absender)?.informationen)?.auswahl_kommunikationspartner,
      )?.gericht,
    );
  const az = node(
    node(node(instanzdaten?.aktenzeichen)?.auswahl_aktenzeichen)?.["aktenzeichen.strukturiert"],
  );
  const registerCode = codeOf(az?.register);
  if (registerCode && isRegisterType(registerCode)) out.registerType = registerCode;
  out.registerNumber = text(az?.laufendeNummer)?.replace(/\s+/g, "");

  // --- parties: legal entity (Rechtsträger, role 287) + officers ---
  const beteiligungen = asArray(node(node(root.grunddaten)?.verfahrensdaten)?.beteiligung).map(node);
  for (const bet of beteiligungen) {
    if (!bet) continue;
    const roles = asArray(bet.rolle)
      .map((r) => codeOf(node(r)?.rollenbezeichnung))
      .filter((c): c is string => Boolean(c));
    const who = node(node(bet.beteiligter)?.auswahl_beteiligter);
    if (!who) continue;

    const org = node(who.organisation);
    const person = node(who.natuerlichePerson);

    if (roles.includes("287") && org) {
      // The registered legal entity itself.
      out.name = text(node(org.bezeichnung)?.["bezeichnung.aktuell"]);
      out.legalFormCode = codeOf(node(org.angabenZurRechtsform)?.rechtsform);
      out.seatCity = text(node(org.sitz)?.ort);
      const an = node(org.anschrift);
      if (an) {
        out.address = {
          street: text(an.strasse),
          houseNumber: text(an.hausnummer),
          postalCode: text(an.postleitzahl),
          city: text(an.ort),
        };
      }
      continue;
    }

    // Officers: first role code we have a curated label for wins.
    const officerCode = roles.find((c) => ROLE_LABELS[c]);
    if (!officerCode) continue; // unknown/administrative role — ignored, never guessed

    if (person) {
      const full = node(person.vollerName);
      const name = [text(full?.vorname), text(full?.nachname)].filter(Boolean).join(" ");
      if (!name) continue;
      const birth = text(node(person.geburt)?.geburtsdatum);
      // GDPR minimization (security charter §7.3.2): birth YEAR only.
      const birthYear = birth?.match(/^(\d{4})/) ? Number(birth.slice(0, 4)) : undefined;
      out.officers.push({
        name,
        role: ROLE_LABELS[officerCode],
        roleCode: officerCode,
        birthYear,
        city: text(node(person.anschrift)?.ort),
      });
    } else if (org) {
      // Corporate officer (e.g. GmbH as persönlich haftende Gesellschafterin).
      const name = text(node(org.bezeichnung)?.["bezeichnung.aktuell"]);
      if (!name) continue;
      out.officers.push({ name, role: ROLE_LABELS[officerCode], roleCode: officerCode });
    }
  }

  // --- fachdaten: basisdaten, purpose, entry texts, status ---
  const fach = node(root.fachdatenRegister);
  const basis = node(fach?.basisdatenRegister);
  const traeger = node(basis?.rechtstraeger);
  if (traeger) {
    out.name ??= text(node(traeger.bezeichnung)?.["bezeichnung.aktuell"]);
    out.legalFormCode ??= codeOf(node(traeger.angabenZurRechtsform)?.rechtsform);
    out.seatCity ??= text(node(traeger.sitz)?.ort);
    const an = node(traeger.anschrift);
    if (!out.address && an) {
      out.address = {
        street: text(an.strasse),
        houseNumber: text(an.hausnummer),
        postalCode: text(an.postleitzahl),
        city: text(an.ort),
      };
    }
    out.statusCode ??= codeOf(traeger.status);
  }
  out.purpose = text(basis?.gegenstand);
  out.statusCode ??= codeOf(fach?.statusRechtstraeger);

  const auszug = node(fach?.auszug);
  out.lastEntryDate = text(auszug?.letzteEintragung);
  const entries = text(auszug?.anzahlEintragungen);
  out.entryCount = entries !== undefined && /^\d+$/.test(entries) ? Number(entries) : undefined;

  let dissolvedInText = false;
  for (const e of asArray(auszug?.eintragungstext).map(node)) {
    const t = text(e?.text);
    if (!t) continue;
    const lower = t.toLowerCase();
    const dateM = t.match(GERMAN_DATE_RE);
    if (dateM && /gesellschaftsvertrag vom|satzung vom/.test(lower)) {
      const iso = germanDateToIso(dateM);
      if (!out.foundingDate || iso < out.foundingDate) out.foundingDate = iso;
    }
    if (/\baufgelöst\b/.test(lower)) dissolvedInText = true;
  }

  // --- status: explicit code > winding-up/insolvency officers > entry text ---
  if (out.statusCode && STATUS_CODES[out.statusCode]) {
    out.status = STATUS_CODES[out.statusCode];
  } else if (
    out.officers.some((o) => DISSOLUTION_ROLE_CODES.has(o.roleCode) || INSOLVENCY_ROLE_CODES.has(o.roleCode))
  ) {
    out.status = "inactive";
  } else if (dissolvedInText) {
    out.status = "inactive";
  } else if (out.name) {
    // A current SI extract for a recognized entity with no winding-up signal.
    out.status = "active";
  }

  return out.name || out.registerNumber ? out : null;
}
