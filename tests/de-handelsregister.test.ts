import { beforeEach, describe, expect, it } from "vitest";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { DB } from "@/db";
import {
  chooseBackfillMatch,
  hitToNormalized,
  parseRegisterId,
  parseResultsPage,
  parseSiXml,
  registryKeyFor,
  resetBudgetForTests,
  siToNormalized,
  MAX_REQUESTS_PER_WINDOW,
  PortalBudgetError,
} from "@/connectors/de-handelsregister";
import { parseDeKey } from "@/connectors/de-handelsregister";
import { budgetRemaining, budgetUsed, takeBudget } from "@/connectors/de-handelsregister/budget";
import type { PortalHit } from "@/connectors/de-handelsregister/parse";
import { persistCompany } from "@/connectors/persist";
import { isExecRole } from "@/scoring/registry";
import { normalizeCompanyName } from "@/lib/entity-match";
import type { NormalizedCompany, Provenance } from "@/lib/types";

/**
 * P3-02b de-handelsregister connector: XJustiz SI parsing, results-page
 * parsing, conservative backfill entity matching, and the hard request
 * budget. SYNTHETIC fixtures only — the XML below mirrors the structure of a
 * real portal SI download (nachricht.reg.0400003) with invented data; tests
 * never touch the live portal.
 */

// ------------------------------------------------------------ fixtures

/** Synthetic SI: active GmbH with a Geschäftsführerin, a Prokurist, and an
 *  unknown-role person that must be ignored. */
const SI_ACTIVE = `<?xml version="1.0"?><tns:nachricht.reg.0400003 xmlns:tns="http://www.xjustiz.de" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<tns:nachrichtenkopf>
  <tns:erstellungszeitpunkt>2026-07-07T09:00:00Z</tns:erstellungszeitpunkt>
  <tns:absender><tns:informationen><tns:auswahl_kommunikationspartner>
    <tns:gericht listURI="urn:xoev-de:xjustiz:codeliste:gds.gerichte"><!--Amtsgericht Köln--><code>R3306</code></tns:gericht>
  </tns:auswahl_kommunikationspartner></tns:informationen></tns:absender>
</tns:nachrichtenkopf>
<tns:grunddaten><tns:verfahrensdaten>
  <tns:instanzdaten>
    <tns:auswahl_instanzbehoerde><tns:gericht><code>R3306</code></tns:gericht></tns:auswahl_instanzbehoerde>
    <tns:aktenzeichen><tns:auswahl_aktenzeichen><tns:aktenzeichen.strukturiert>
      <tns:register><code>HRB</code></tns:register>
      <tns:laufendeNummer>99999</tns:laufendeNummer><tns:jahr/>
    </tns:aktenzeichen.strukturiert></tns:auswahl_aktenzeichen></tns:aktenzeichen>
  </tns:instanzdaten>
  <tns:beteiligung>
    <tns:rolle><tns:rollennummer>1</tns:rollennummer>
      <tns:rollenbezeichnung><!--Rechtsträger(in)--><code>287</code></tns:rollenbezeichnung></tns:rolle>
    <tns:beteiligter><tns:beteiligtennummer>1</tns:beteiligtennummer><tns:auswahl_beteiligter><tns:organisation>
      <tns:bezeichnung><tns:bezeichnung.aktuell>Musterbau Testfirma GmbH</tns:bezeichnung.aktuell></tns:bezeichnung>
      <tns:angabenZurRechtsform><tns:rechtsform><!--GmbH--><code>221110</code></tns:rechtsform></tns:angabenZurRechtsform>
      <tns:sitz><tns:ort>Köln</tns:ort></tns:sitz>
      <tns:anschrift><tns:anschriftstyp><code>003</code></tns:anschriftstyp>
        <tns:strasse>Beispielstraße</tns:strasse><tns:hausnummer>12</tns:hausnummer>
        <tns:postleitzahl>50667</tns:postleitzahl><tns:ort>Köln</tns:ort>
        <tns:staat><code>000</code></tns:staat></tns:anschrift>
    </tns:organisation></tns:auswahl_beteiligter></tns:beteiligter>
  </tns:beteiligung>
  <tns:beteiligung>
    <tns:rolle><tns:rollennummer>2</tns:rollennummer>
      <tns:rollenbezeichnung><!--Registergericht--><code>288</code></tns:rollenbezeichnung></tns:rolle>
    <tns:beteiligter><tns:beteiligtennummer>2</tns:beteiligtennummer><tns:auswahl_beteiligter><tns:organisation>
      <tns:bezeichnung><tns:bezeichnung.aktuell>Amtsgericht Köln</tns:bezeichnung.aktuell></tns:bezeichnung>
    </tns:organisation></tns:auswahl_beteiligter></tns:beteiligter>
  </tns:beteiligung>
  <tns:beteiligung>
    <tns:rolle><tns:rollennummer>3</tns:rollennummer>
      <tns:rollenbezeichnung><!--Geschäftsführer(in)--><code>086</code></tns:rollenbezeichnung></tns:rolle>
    <tns:beteiligter><tns:beteiligtennummer>3</tns:beteiligtennummer><tns:auswahl_beteiligter><tns:natuerlichePerson>
      <tns:vollerName><tns:vorname>Erika</tns:vorname><tns:nachname>Musterfrau</tns:nachname></tns:vollerName>
      <tns:geburt><tns:geburtsdatum>1962-04-17</tns:geburtsdatum></tns:geburt>
      <tns:anschrift><tns:ort>Köln</tns:ort></tns:anschrift>
    </tns:natuerlichePerson></tns:auswahl_beteiligter></tns:beteiligter>
  </tns:beteiligung>
  <tns:beteiligung>
    <tns:rolle><tns:rollennummer>4</tns:rollennummer>
      <tns:rollenbezeichnung><!--Prokurist(in)--><code>285</code></tns:rollenbezeichnung></tns:rolle>
    <tns:beteiligter><tns:beteiligtennummer>4</tns:beteiligtennummer><tns:auswahl_beteiligter><tns:natuerlichePerson>
      <tns:vollerName><tns:vorname>Max</tns:vorname><tns:nachname>Mustermann</tns:nachname></tns:vollerName>
      <tns:geburt><tns:geburtsdatum>1980-11-02</tns:geburtsdatum></tns:geburt>
    </tns:natuerlichePerson></tns:auswahl_beteiligter></tns:beteiligter>
  </tns:beteiligung>
  <tns:beteiligung>
    <tns:rolle><tns:rollennummer>5</tns:rollennummer>
      <tns:rollenbezeichnung><!--Einreicher(in), not an officer--><code>215</code></tns:rollenbezeichnung></tns:rolle>
    <tns:beteiligter><tns:beteiligtennummer>5</tns:beteiligtennummer><tns:auswahl_beteiligter><tns:natuerlichePerson>
      <tns:vollerName><tns:vorname>Nota</tns:vorname><tns:nachname>Rin</tns:nachname></tns:vollerName>
    </tns:natuerlichePerson></tns:auswahl_beteiligter></tns:beteiligter>
  </tns:beteiligung>
</tns:verfahrensdaten></tns:grunddaten>
<tns:schriftgutobjekte/>
<tns:fachdatenRegister fachdatenRegisterVersion="3.5">
  <tns:auszug>
    <tns:eintragungstext><tns:spalte>6</tns:spalte><tns:position>1</tns:position><tns:laufendeNummer>1</tns:laufendeNummer>
      <tns:eintragungsart><!--Satzung--><code>009</code></tns:eintragungsart>
      <tns:text>Gesellschaftsvertrag vom 05.03.1998</tns:text></tns:eintragungstext>
    <tns:eintragungstext><tns:spalte>7</tns:spalte><tns:position>2</tns:position><tns:laufendeNummer>2</tns:laufendeNummer>
      <tns:eintragungsart><code>004</code></tns:eintragungsart>
      <tns:text>Die Gesellschafterversammlung vom 01.02.2015 hat die Änderung des Gesellschaftsvertrages beschlossen.</tns:text></tns:eintragungstext>
    <tns:abrufdatum>2026-07-07</tns:abrufdatum>
    <tns:letzteEintragung>2025-09-30</tns:letzteEintragung>
    <tns:anzahlEintragungen>7</tns:anzahlEintragungen>
  </tns:auszug>
  <tns:basisdatenRegister>
    <tns:rechtstraeger>
      <tns:bezeichnung><tns:bezeichnung.aktuell>Musterbau Testfirma GmbH</tns:bezeichnung.aktuell></tns:bezeichnung>
      <tns:angabenZurRechtsform><tns:rechtsform><code>221110</code></tns:rechtsform></tns:angabenZurRechtsform>
      <tns:sitz><tns:ort>Köln</tns:ort></tns:sitz>
    </tns:rechtstraeger>
    <tns:gegenstand>Herstellung und Vertrieb von Befestigungstechnik für den Hochbau.</tns:gegenstand>
  </tns:basisdatenRegister>
  <tns:auswahl_zusatzangaben><tns:kapitalgesellschaft><tns:kapital><tns:hoehe>
    <tns:zahl>50000.00</tns:zahl></tns:hoehe></tns:kapital></tns:kapitalgesellschaft></tns:auswahl_zusatzangaben>
</tns:fachdatenRegister>
</tns:nachricht.reg.0400003>`;

/** Same structure with a Liquidator and dissolution entry text. */
const SI_LIQUIDATION = SI_ACTIVE
  .replace("<!--Geschäftsführer(in)--><code>086</code>", "<!--Liquidator(in)--><code>107</code>")
  .replace(
    "<tns:text>Gesellschaftsvertrag vom 05.03.1998</tns:text>",
    "<tns:text>Gesellschaftsvertrag vom 05.03.1998</tns:text></tns:eintragungstext><tns:eintragungstext><tns:eintragungsart><code>006</code></tns:eintragungsart><tns:text>Die Gesellschaft ist aufgelöst.</tns:text>",
  );

/** Explicit status element wins over everything else. */
const SI_EXPLICIT_DELETED = SI_ACTIVE.replace(
  "<tns:sitz><tns:ort>Köln</tns:ort></tns:sitz>\n    </tns:rechtstraeger>",
  '<tns:sitz><tns:ort>Köln</tns:ort></tns:sitz>\n    <tns:status listURI="urn:xoev-de:xjustiz:codeliste:reg.status-rechtstraeger"><code>002</code></tns:status>\n    </tns:rechtstraeger>',
);

/** Unknown future elements sprinkled in must be ignored, never break parsing. */
const SI_WITH_UNKNOWN = SI_ACTIVE.replace(
  "<tns:gegenstand>",
  "<tns:zukunftselement><tns:wert>42</tns:wert></tns:zukunftselement><tns:gegenstand>",
).replace(
  "<tns:geburt><tns:geburtsdatum>1962-04-17</tns:geburtsdatum></tns:geburt>",
  "<tns:geburt><tns:geburtsdatum>1962-04-17</tns:geburtsdatum><tns:geburtsort>Köln</tns:geburtsort></tns:geburt><tns:fremdesFeld>x</tns:fremdesFeld>",
);

function resultsRow(idx: number, opts: { court: string; reg: string; name: string; city: string; status: string; si?: boolean }): string {
  const linkId = `ergebnissForm:selectedSuchErgebnisFormTable:${idx}:j_idt227:6:fade_`;
  return `<tr data-ri="${idx}" class="ui-widget-content" role="row"><td role="gridcell">
    <td role="gridcell" class="ui-panelgrid-cell fontTableNameSize" colspan="5">Nordrhein-Westfalen  <span class="fontWeightBold"> Amtsgericht ${opts.court} ${opts.reg}  </span></td>
    <td role="gridcell" class="ui-panelgrid-cell"><span class="marginLeft20">${opts.name}</span></td>
    <td role="gridcell" class="ui-panelgrid-cell sitzSuchErgebnisse"><span class="verticalText ">${opts.city}</span></td>
    <td role="gridcell"><span class="verticalText">${opts.status}</span></td>
    ${opts.si === false ? `<span class="dokumentList notUnderlinedText">SI</span>` : `<a id="${linkId}" href="#" class="ui-commandlink"><span id="x${idx}" class="underlinedText">SI</span></a>`}
  </td></tr>`;
}

function resultsPage(rows: string): string {
  return `<html><body>
  <form id="ergebnissForm" name="ergebnissForm" method="post" action="/rp_web/sucheErgebnisse/welcome.xhtml?cid=1">
  <input type="hidden" name="javax.faces.ViewState" value="-1234567890:987654321" autocomplete="off" />
  <table><tbody>${rows}</tbody></table></form></body></html>`;
}

// ------------------------------------------------------------ SI parsing

describe("XJustiz SI parsing (conservative)", () => {
  it("extracts identity, registration, address, purpose and history", () => {
    const si = parseSiXml(SI_ACTIVE);
    expect(si).not.toBeNull();
    expect(si!.name).toBe("Musterbau Testfirma GmbH");
    expect(si!.courtCode).toBe("R3306");
    expect(si!.registerType).toBe("HRB");
    expect(si!.registerNumber).toBe("99999");
    expect(si!.legalFormCode).toBe("221110");
    expect(si!.seatCity).toBe("Köln");
    expect(si!.address).toEqual({
      street: "Beispielstraße",
      houseNumber: "12",
      postalCode: "50667",
      city: "Köln",
    });
    expect(si!.purpose).toContain("Befestigungstechnik");
    expect(si!.foundingDate).toBe("1998-03-05");
    expect(si!.lastEntryDate).toBe("2025-09-30");
    expect(si!.entryCount).toBe(7);
    expect(si!.status).toBe("active");
  });

  it("ingests management roles only and truncates birth dates to the YEAR", () => {
    const si = parseSiXml(SI_ACTIVE)!;
    expect(si.officers).toHaveLength(2); // Einreicherin (215) ignored
    const gf = si.officers.find((o) => o.roleCode === "086")!;
    expect(gf.name).toBe("Erika Musterfrau");
    expect(gf.role).toBe("Geschäftsführer");
    expect(gf.birthYear).toBe(1962);
    expect(JSON.stringify(si.officers)).not.toContain("1962-04-17"); // GDPR: full date never survives
    const prokurist = si.officers.find((o) => o.roleCode === "285")!;
    expect(prokurist.birthYear).toBe(1980);
  });

  it("derives liquidation from a Liquidator role + dissolution text", () => {
    const si = parseSiXml(SI_LIQUIDATION)!;
    expect(si.officers.some((o) => o.roleCode === "107")).toBe(true);
    expect(si.status).toBe("inactive");
  });

  it("prefers an explicit status element over role/text heuristics", () => {
    const si = parseSiXml(SI_EXPLICIT_DELETED)!;
    expect(si.statusCode).toBe("002");
    expect(si.status).toBe("inactive");
  });

  it("ignores unknown elements without failing or inventing fields", () => {
    const si = parseSiXml(SI_WITH_UNKNOWN);
    expect(si).not.toBeNull();
    expect(si!.name).toBe("Musterbau Testfirma GmbH");
    expect(si!.officers.find((o) => o.roleCode === "086")!.birthYear).toBe(1962);
  });

  it("returns null for non-XJustiz payloads instead of guessing", () => {
    expect(parseSiXml("<html><body>Session expired</body></html>")).toBeNull();
    expect(parseSiXml("not xml at all")).toBeNull();
  });
});

// ------------------------------------------------------------ normalize

describe("SI -> NormalizedCompany", () => {
  it("carries per-field provenance in the memo's ref format", () => {
    const si = parseSiXml(SI_ACTIVE)!;
    const nc = siToNormalized(si, { fetchedAt: "2026-07-07T09:00:00.000Z" })!;
    expect(nc.registryKey).toBe("DE:R3306:HRB99999");
    expect(nc.country).toBe("DE");
    expect(nc.name.value).toBe("Musterbau Testfirma GmbH");
    expect(nc.legalForm?.value).toBe("GmbH");
    expect(nc.registryId?.value).toBe("HRB 99999 (Amtsgericht Köln)");
    expect(nc.status?.value).toBe("active");
    expect(nc.incorporated?.value).toBe("1998-03-05");
    expect(nc.description?.value).toContain("Befestigungstechnik");
    expect(nc.address?.value.city).toBe("Köln");
    expect(nc.address?.value.line).toBe("Beispielstraße 12");

    const provs: Provenance[] = [
      nc.name.prov,
      nc.registryId!.prov,
      nc.legalForm!.prov,
      nc.status!.prov,
      nc.address!.prov,
      nc.incorporated!.prov,
      nc.description!.prov,
      nc.officers!.prov,
    ];
    for (const p of provs) {
      expect(p.source).toBe("de-handelsregister");
      expect(p.ref).toBe("HRB 99999, Amtsgericht Köln — SI, www.handelsregister.de");
      expect(p.fetchedAt).toBe("2026-07-07T09:00:00.000Z");
      expect(p.method).toBe("structured_parse");
    }
    expect(nc.officers!.list.map((o) => o.birthYear)).toEqual([1962, 1980]);
    // Absent by design (memo §3): the register has no financials/headcount.
    expect(nc.financials).toBeUndefined();
    expect(nc.employees).toBeUndefined();
    expect(nc.industry).toBeUndefined();
  });

  it("refuses to normalize without the full registration identity", () => {
    const si = parseSiXml(SI_ACTIVE)!;
    expect(siToNormalized({ ...si, courtCode: undefined })).toBeNull();
    expect(siToNormalized({ ...si, registerNumber: undefined })).toBeNull();
    // …unless the hit-list context supplies the missing part.
    const nc = siToNormalized(
      { ...si, courtCode: undefined },
      { hit: { courtCode: "R3306", registerType: "HRB", registerNumber: "99999" } },
    );
    expect(nc?.registryKey).toBe("DE:R3306:HRB99999");
  });

  it("prefers the canonical hit-list court code over a branch-suffixed SI sender", () => {
    // Observed live: SI sender "Y1206V" (Jena branch) vs dropdown code "Y1206".
    const si = parseSiXml(SI_ACTIVE)!;
    const nc = siToNormalized(
      { ...si, courtCode: "Y1206V" },
      { hit: { courtCode: "Y1206", registerType: "HRB", registerNumber: "99999" } },
    )!;
    expect(nc.registryKey).toBe("DE:Y1206:HRB99999");
    expect(nc.registryId?.value).toBe("HRB 99999 (Amtsgericht Jena)");
    // Without hit context the unknown code is still used (never fabricated).
    const bare = siToNormalized({ ...si, courtCode: "Y1206V" })!;
    expect(bare.registryKey).toBe("DE:Y1206V:HRB99999");
  });

  it("builds registry keys the enrich path can parse back", () => {
    expect(registryKeyFor("R3306", "HRB", "45250")).toBe("DE:R3306:HRB45250");
    expect(parseDeKey("DE:R3306:HRB45250")).toEqual({
      courtCode: "R3306",
      registerType: "HRB",
      registerNumber: "45250",
    });
    expect(parseDeKey("LEI:529900XXXX")).toBeNull();
    expect(parseDeKey("DK:12345678")).toBeNull();
  });
});

// ------------------------------------------------------------ results page

describe("results-page parsing", () => {
  it("extracts hits with court code, register id, status and SI link", () => {
    const html = resultsPage(
      resultsRow(0, { court: "Köln", reg: "HRB 45250", name: "Musterbau Testfirma GmbH", city: "Köln", status: "aktuell" }) +
        resultsRow(1, { court: "Bonn", reg: "HRA 777", name: "Alt Handel e.K.", city: "Bonn", status: "gelöscht", si: false }),
    );
    const page = parseResultsPage(html)!;
    expect(page.viewState).toBe("-1234567890:987654321");
    expect(page.formAction).toBe("/rp_web/sucheErgebnisse/welcome.xhtml?cid=1");
    expect(page.hits).toHaveLength(2);

    const [a, b] = page.hits;
    expect(a).toMatchObject({
      court: "Köln",
      courtCode: "R3306",
      registerType: "HRB",
      registerNumber: "45250",
      name: "Musterbau Testfirma GmbH",
      city: "Köln",
      statusText: "aktuell",
    });
    expect(a.siLinkId).toContain(":0:j_idt227:6:fade_");
    expect(b.registerType).toBe("HRA");
    expect(b.siLinkId).toBeUndefined(); // SI not offered -> never fabricated
  });

  it("maps hit-list stubs honestly: 'aktuell' is NOT an active-status claim", () => {
    const html = resultsPage(
      resultsRow(0, { court: "Köln", reg: "HRB 1", name: "A GmbH", city: "Köln", status: "aktuell" }) +
        resultsRow(1, { court: "Köln", reg: "HRB 2", name: "B GmbH", city: "Köln", status: "gelöscht" }),
    );
    const [current, deleted] = parseResultsPage(html)!.hits;
    expect(hitToNormalized(current, "2026-07-07T00:00:00Z")!.status).toBeUndefined();
    expect(hitToNormalized(deleted, "2026-07-07T00:00:00Z")!.status?.value).toBe("inactive");
  });

  it("returns null when the page is not a results page", () => {
    expect(parseResultsPage("<html><body>Wartungsarbeiten</body></html>")).toBeNull();
  });
});

// ------------------------------------------------------------ register ids

describe("GLEIF registeredAs parsing", () => {
  it("parses the common register designations", () => {
    expect(parseRegisterId("HRB 107565")).toEqual({ registerType: "HRB", registerNumber: "107565" });
    expect(parseRegisterId("HRB107565")).toEqual({ registerType: "HRB", registerNumber: "107565" });
    expect(parseRegisterId("Amtsgericht München HRA 123")).toEqual({ registerType: "HRA", registerNumber: "123" });
    expect(parseRegisterId("hrb 44444")).toEqual({ registerType: "HRB", registerNumber: "44444" });
    expect(parseRegisterId("GNR 55")).toEqual({ registerType: "GnR", registerNumber: "55" });
  });

  it("refuses designations without a register type", () => {
    expect(parseRegisterId("107565")).toBeNull();
    expect(parseRegisterId("LEI 529900T8BM49AURSDO55")).toBeNull();
    expect(parseRegisterId(undefined)).toBeNull();
    expect(parseRegisterId("")).toBeNull();
  });
});

// ------------------------------------------------------------ entity match

function hit(over: Partial<PortalHit>): PortalHit {
  return {
    court: "Köln",
    courtCode: "R3306",
    registerType: "HRB",
    registerNumber: "99999",
    name: "Musterbau Testfirma GmbH",
    city: "Köln",
    statusText: "aktuell",
    siLinkId: "ergebnissForm:x:0:y:6:fade_",
    ...over,
  };
}

describe("backfill entity matching (conservative, refusal-first)", () => {
  const stub = { name: "Musterbau Testfirma GmbH", city: "Köln" };

  it("accepts the single hit that agrees on normalized name", () => {
    const res = chooseBackfillMatch(stub, [hit({})]);
    expect(res).toEqual({ index: 0 });
  });

  it("accepts across legal-form spelling variants (GmbH vs Gesellschaft mbH)", () => {
    expect(normalizeCompanyName("Musterbau Testfirma Gesellschaft mbH")).toBe(
      normalizeCompanyName("Musterbau Testfirma GmbH"),
    );
    const res = chooseBackfillMatch(stub, [hit({ name: "Musterbau Testfirma Gesellschaft mbH" })]);
    expect(res).toEqual({ index: 0 });
  });

  it("refuses when no hit matches the name", () => {
    const res = chooseBackfillMatch(stub, [hit({ name: "Andere Firma GmbH" })]);
    expect(res).toHaveProperty("refused");
  });

  it("refuses ambiguity: same name twice and no city to disambiguate", () => {
    const res = chooseBackfillMatch({ name: stub.name, city: undefined }, [hit({}), hit({ city: "Bonn" })]);
    expect(res).toHaveProperty("refused");
    expect((res as { refused: string }).refused).toContain("ambiguous");
  });

  it("disambiguates same-name hits by city when exactly one agrees", () => {
    const res = chooseBackfillMatch(stub, [hit({ city: "Bonn" }), hit({ city: "Köln" })]);
    expect(res).toEqual({ index: 1 });
  });

  it("refuses when even the city cannot disambiguate", () => {
    const res = chooseBackfillMatch(stub, [hit({}), hit({})]);
    expect(res).toHaveProperty("refused");
  });

  it("refuses a city contradiction on a single name match", () => {
    const res = chooseBackfillMatch(stub, [hit({ city: "München" })]);
    expect(res).toHaveProperty("refused");
    expect((res as { refused: string }).refused).toContain("city mismatch");
  });

  it("accepts an Ortsteil-extended city as the same place, at word boundaries only", () => {
    // Live case: GLEIF "Buttstädt OT Kleinbrembach" vs register "Buttstädt".
    const ot = { name: stub.name, city: "Buttstädt OT Kleinbrembach" };
    expect(chooseBackfillMatch(ot, [hit({ city: "Buttstädt" })])).toEqual({ index: 0 });
    // Prefix without a boundary is a different town, not an extension.
    expect(
      chooseBackfillMatch({ name: stub.name, city: "Buttstädter" }, [hit({ city: "Buttstädt" })]),
    ).toHaveProperty("refused");
  });

  it("refuses names too generic for safe matching", () => {
    const res = chooseBackfillMatch({ name: "Bau GmbH", city: "Köln" }, [hit({ name: "Bau GmbH" })]);
    expect(res).toHaveProperty("refused");
  });

  it("refuses a match whose hit offers no SI document", () => {
    const res = chooseBackfillMatch(stub, [hit({ siLinkId: undefined })]);
    expect(res).toHaveProperty("refused");
  });

  it("refuses an empty hit list", () => {
    expect(chooseBackfillMatch(stub, [])).toHaveProperty("refused");
  });
});

// ------------------------------------------------------------ budget

describe("hard request budget (ToS cap 60/h)", () => {
  beforeEach(() => resetBudgetForTests());

  it("stays strictly below the documented 60/h portal cap", () => {
    expect(MAX_REQUESTS_PER_WINDOW).toBeLessThan(60);
  });

  it("refuses the request that would exceed the rolling window", () => {
    const t0 = Date.parse("2026-07-07T10:00:00Z");
    for (let i = 0; i < MAX_REQUESTS_PER_WINDOW; i++) takeBudget(1, t0 + i * 1000);
    expect(budgetRemaining(t0 + 60_000)).toBe(0);
    expect(() => takeBudget(1, t0 + 61_000)).toThrow(PortalBudgetError);
  });

  it("frees budget only as requests age out of the 60-minute window", () => {
    const t0 = Date.parse("2026-07-07T10:00:00Z");
    for (let i = 0; i < MAX_REQUESTS_PER_WINDOW; i++) takeBudget(1, t0);
    expect(() => takeBudget(1, t0 + 30 * 60_000)).toThrow(PortalBudgetError); // 30 min: still capped
    const later = t0 + 61 * 60_000;
    expect(budgetUsed(later)).toBe(0); // window slid
    expect(() => takeBudget(1, later)).not.toThrow();
  });

  it("reserves multi-request flows atomically", () => {
    const t0 = Date.parse("2026-07-07T10:00:00Z");
    takeBudget(MAX_REQUESTS_PER_WINDOW - 1, t0);
    expect(() => takeBudget(2, t0 + 1000)).toThrow(PortalBudgetError);
    expect(budgetUsed(t0 + 2000)).toBe(MAX_REQUESTS_PER_WINDOW - 1); // failed take consumed nothing
    expect(() => takeBudget(1, t0 + 3000)).not.toThrow();
  });
});

// ------------------------------------------------------------ persistence

describe("issuing-registry merge protection (persist)", () => {
  function freshDb(): DB {
    const sqlite = new Database(":memory:");
    sqlite.pragma("foreign_keys = ON");
    const db = drizzle(sqlite, { schema }) as unknown as DB;
    migrate(db, { migrationsFolder: path.resolve(__dirname, "../drizzle") });
    return db;
  }

  const gleifProv: Provenance = {
    source: "gleif",
    ref: "https://api.gleif.org/api/v1/lei-records?filter=test",
    fetchedAt: "2026-07-01T00:00:00Z",
  };
  const hrProv: Provenance = {
    source: "de-handelsregister",
    ref: "HRB 99999, Amtsgericht Köln — SI, www.handelsregister.de",
    fetchedAt: "2026-07-07T09:00:00Z",
    method: "structured_parse",
  };

  it("keeps register-sourced fields when the aggregator re-syncs", () => {
    const db = freshDb();
    const gleifStub: NormalizedCompany = {
      registryKey: "LEI:5299001TESTTESTTEST0",
      country: "DE",
      name: { value: "Musterbau Testfirma GmbH", prov: gleifProv },
      lei: { value: "5299001TESTTESTTEST0", prov: gleifProv },
      status: { value: "active", prov: gleifProv },
    };
    const first = persistCompany(db, gleifStub);

    // Backfill upgrades the key, then persists the register extract.
    db.update(schema.companies)
      .set({ registryKey: "DE:R3306:HRB99999" })
      .where(eq(schema.companies.id, first.companyId))
      .run();
    const si = parseSiXml(SI_LIQUIDATION)!;
    const nc = siToNormalized(si, { fetchedAt: "2026-07-07T09:00:00Z" })!;
    persistCompany(db, nc);

    let row = db.select().from(schema.companies).where(eq(schema.companies.id, first.companyId)).get()!;
    expect(row.status).toBe("inactive"); // register: in liquidation
    expect(row.lei).toBe("5299001TESTTESTTEST0"); // GLEIF field kept

    // A later GLEIF re-sync claims "active" — must NOT overwrite the register.
    persistCompany(db, {
      ...gleifStub,
      registryKey: "DE:R3306:HRB99999",
      status: { value: "active", prov: { ...gleifProv, fetchedAt: "2026-07-08T00:00:00Z" } },
    });
    row = db.select().from(schema.companies).where(eq(schema.companies.id, first.companyId)).get()!;
    expect(row.status).toBe("inactive");
    const prov = JSON.parse(row.provJson) as Record<string, Provenance>;
    expect(prov.status.source).toBe("de-handelsregister");
    expect(prov.officers?.source).toBe("de-handelsregister"); // officer prov recorded

    // The register itself may update its own fields any time.
    persistCompany(db, {
      ...nc,
      status: { value: "active", prov: { ...hrProv, fetchedAt: "2026-08-01T00:00:00Z" } },
    });
    row = db.select().from(schema.companies).where(eq(schema.companies.id, first.companyId)).get()!;
    expect(row.status).toBe("active");
  });

  it("stores German officers with birth years via the normal officer path", () => {
    const db = freshDb();
    const nc = siToNormalized(parseSiXml(SI_ACTIVE)!, { fetchedAt: "2026-07-07T09:00:00Z" })!;
    const { companyId } = persistCompany(db, nc);
    const rows = db.select().from(schema.officers).where(eq(schema.officers.companyId, companyId)).all();
    expect(rows).toHaveLength(2);
    const gf = rows.find((r) => r.roleCode === "086")!;
    expect(gf.birthYear).toBe(1962);
    expect(gf.source).toBe("de-handelsregister");
    expect(gf.ref).toContain("Amtsgericht Köln");
  });
});

// ------------------------------------------------------------ scoring roles

describe("German register roles feed succession scoring", () => {
  it("classifies management/ownership register roles as executive", () => {
    for (const role of [
      "Geschäftsführer",
      "Geschäftsführerin",
      "Geschäftsführender Gesellschafter",
      "Geschäftsführender Direktor",
      "Vorstand",
      "Vorstandsvorsitzender",
      "Inhaber",
      "Inhaber der Firma",
      "Persönlich haftender Gesellschafter",
      "Geschäftsleiter",
    ]) {
      expect(isExecRole(role), role).toBe(true);
    }
  });

  it("does not classify representation/winding-up roles as executive", () => {
    for (const role of [
      "Prokurist",
      "Liquidator",
      "Insolvenzverwalter",
      // Representative OF the personally liable partner, not the partner:
      "Vertreter des persönlich haftenden Gesellschafters",
    ]) {
      expect(isExecRole(role), role).toBe(false);
    }
  });
});
