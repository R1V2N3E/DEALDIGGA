/**
 * XJustiz / Registerportal code tables used by the de-handelsregister
 * connector. All lists are conservative subsets of the official public code
 * lists (www.xrepository.de), captured 2026-07-07:
 *  - courts: the portal's own Registergericht dropdown (XJustiz
 *    gds.gerichte codes, e.g. R3306 = Amtsgericht Köln)
 *  - roles: urn:xoev-de:xjustiz:codeliste:gds.rollenbezeichnung v3.3
 *  - legal forms: urn:xoev-de:xunternehmen:codeliste:rechtsformen v2.4
 *  - status: urn:xoev-de:xjustiz:codeliste:reg.status-rechtstraeger v2.0
 * Codes not in these maps are ignored, never guessed (conservative parsing).
 */

/** XJustiz court code -> Amtsgericht name, from the portal's own search form. */
export const COURTS: Record<string, string> = {
  B1204: "Freiburg",
  B1601: "Mannheim",
  B2609: "Stuttgart",
  B2805: "Ulm",
  D2102: "Augsburg",
  D2201: "Deggendorf",
  D2304: "Kempten (Allgäu)",
  D2404: "Landshut",
  D2505: "Memmingen",
  D2601: "München",
  D2803: "Passau",
  D2910: "Traunstein",
  D3101: "Amberg",
  D3201: "Ansbach",
  D3304: "Fürth",
  D3310: "Nürnberg",
  D3410: "Regensburg",
  D3413: "Straubing",
  D3508: "Weiden i. d. OPf.",
  D4102: "Aschaffenburg",
  D4201: "Bamberg",
  D4301: "Bayreuth",
  D4401: "Coburg",
  D4501: "Hof",
  D4608: "Schweinfurt",
  D4708: "Würzburg",
  D5701: "Ingolstadt",
  F1103: "Berlin (Charlottenburg)",
  G1103: "Cottbus",
  G1207: "Frankfurt (Oder)",
  G1309: "Neuruppin",
  G1312: "Potsdam",
  H1101: "Bremen",
  K1101: "Hamburg",
  M1103: "Darmstadt",
  M1114: "Offenbach am Main",
  M1201: "Frankfurt am Main",
  M1202: "Bad Homburg v.d.H.",
  M1203: "Königstein",
  M1301: "Fulda",
  M1305: "Bad Hersfeld",
  M1405: "Friedberg",
  M1406: "Gießen",
  M1502: "Hanau",
  M1602: "Eschwege",
  M1603: "Fritzlar",
  M1607: "Kassel",
  M1608: "Korbach",
  M1706: "Limburg",
  M1710: "Wetzlar",
  M1809: "Marburg",
  M1906: "Wiesbaden",
  N1105: "Neubrandenburg",
  N1206: "Rostock",
  N1209: "Stralsund",
  N1308: "Schwerin",
  P1103: "Braunschweig",
  P2106: "Stadthagen",
  P2204: "Göttingen",
  P2305: "Hannover",
  P2408: "Hildesheim",
  P2507: "Lüneburg",
  P2613: "Tostedt",
  P2716: "Walsrode",
  P3101: "Aurich",
  P3210: "Oldenburg (Oldenburg)",
  P3313: "Osnabrück",
  R1101: "Düsseldorf",
  R1102: "Neuss",
  R1105: "Langenfeld",
  R1202: "Duisburg",
  R1304: "Kleve",
  R1402: "Krefeld",
  R1504: "Mönchengladbach",
  R1608: "Wuppertal",
  R1901: "Arnsberg",
  R2101: "Bielefeld",
  R2103: "Gütersloh",
  R2108: "Bad Oeynhausen",
  R2201: "Bochum",
  R2204: "Recklinghausen",
  R2307: "Lemgo",
  R2402: "Dortmund",
  R2404: "Hamm",
  R2503: "Essen",
  R2507: "Gelsenkirchen",
  R2602: "Hagen",
  R2604: "Iserlohn",
  R2706: "Steinfurt",
  R2707: "Coesfeld",
  R2713: "Münster",
  R2809: "Paderborn",
  R2909: "Siegen",
  R3101: "Aachen",
  R3103: "Düren",
  R3201: "Bonn",
  R3208: "Siegburg",
  R3306: "Köln",
  T2101: "Bad Kreuznach",
  T2210: "Koblenz",
  T2214: "Montabaur",
  T2304: "Mainz",
  T2408: "Wittlich",
  T3104: "Ludwigshafen a.Rhein (Ludwigshafen)",
  T3201: "Kaiserslautern",
  T3304: "Landau",
  T3403: "Zweibrücken",
  U1104: "Dresden",
  U1206: "Chemnitz",
  U1308: "Leipzig",
  V1102: "Homburg",
  V1103: "Lebach",
  V1104: "Merzig",
  V1105: "Neunkirchen",
  V1107: "Ottweiler",
  V1109: "Saarbrücken",
  V1110: "Saarlouis",
  V1111: "St. Ingbert (St Ingbert)",
  V1112: "St. Wendel (St Wendel)",
  V1115: "Völklingen",
  W1215: "Stendal",
  X1112: "Flensburg",
  X1321: "Pinneberg",
  X1517: "Kiel",
  X1721: "Lübeck",
  Y1101: "Apolda",
  Y1102: "Arnstadt",
  Y1105: "Eisenach",
  Y1106: "Erfurt",
  Y1108: "Gotha",
  Y1109: "Heilbad Heiligenstadt",
  Y1110: "Mühlhausen",
  Y1111: "Nordhausen",
  Y1112: "Sömmerda",
  Y1113: "Sondershausen",
  Y1114: "Weimar",
  Y1201: "Altenburg",
  Y1203: "Gera",
  Y1205: "Greiz",
  Y1206: "Jena",
  Y1208: "Pößneck Zweigstelle Bad Lobenstein",
  Y1209: "Pößneck",
  Y1210: "Rudolstadt",
  Y1214: "Stadtroda",
  Y1301: "Bad Salzungen",
  Y1302: "Hildburghausen",
  Y1303: "Arnstadt Zweigstelle Ilmenau",
  Y1304: "Meiningen",
  Y1307: "Sonneberg",
  Y1308: "Suhl",
};

/** Amtsgericht name (lowercased) -> XJustiz court code, for hit-list mapping. */
export const COURT_CODE_BY_NAME: Record<string, string> = Object.fromEntries(
  Object.entries(COURTS).map(([code, name]) => [name.toLowerCase(), code]),
);

/**
 * gds.rollenbezeichnung codes for register officers we ingest: management,
 * ownership, representation and winding-up roles relevant to succession
 * scoring. Natural persons with codes outside this map are NOT ingested
 * (conservative: no guessed role labels; also keeps out non-officer roles
 * such as Rechtsträger 287 / Registergericht 288 / Einreicher 215).
 */
export const ROLE_LABELS: Record<string, string> = {
  "085": "Geschäftsführender Gesellschafter",
  "086": "Geschäftsführer",
  "095": "Inhaber der Firma",
  "096": "Insolvenzverwalter",
  "107": "Liquidator",
  "194": "Vorstand",
  "246": "Gesellschafter",
  "251": "Partner",
  "252": "Persönlich haftender Gesellschafter",
  "257": "Vorläufiger Insolvenzverwalter",
  "262": "Abwickler",
  "266": "Betriebsleiter",
  "268": "Geschäftsführender Direktor",
  "269": "Geschäftsleiter",
  "274": "Inhaber",
  "280": "Nachtragsabwickler",
  "281": "Nachtragsliquidator",
  "282": "Notgeschäftsführer",
  "283": "Notliquidator",
  "284": "Notvorstand",
  "285": "Prokurist",
  "294": "Vorstandsvorsitzender",
  "322": "Inhaber (nicht eingetragen)",
  "332": "Vertreter des persönlich haftenden Gesellschafters",
  "333": "Werkleiter",
};

/** Roles that signal the entity is being wound up (status: inactive). */
export const DISSOLUTION_ROLE_CODES = new Set(["107", "262", "280", "281", "283"]);

/** Insolvency administration roles (status: inactive, gate-relevant). */
export const INSOLVENCY_ROLE_CODES = new Set(["096", "257"]);

/**
 * xunternehmen rechtsformen codes -> short legal-form label (register-relevant
 * subset of the 146-row list; Kategorie rows excluded by construction).
 */
export const LEGAL_FORM_LABELS: Record<string, string> = {
  "111000": "OHG",
  "111100": "OHG",
  "111211": "GmbH & Co. OHG",
  "111212": "UG & Co. OHG",
  "111221": "AG & Co. OHG",
  "111222": "SE & Co. OHG",
  "111230": "KGaA & Co. OHG",
  "111240": "Ltd. & Co. OHG",
  "111310": "eG & Co. OHG",
  "112000": "KG",
  "112100": "KG",
  "112211": "GmbH & Co. KG",
  "112212": "UG & Co. KG",
  "112221": "AG & Co. KG",
  "112222": "SE & Co. KG",
  "112230": "KGaA & Co. KG",
  "112240": "Ltd. & Co. KG",
  "112310": "eG & Co. KG",
  "112410": "GbR & Co. KG",
  "112600": "Investment-KG",
  "113000": "EWIV",
  "123000": "eGbR",
  "131000": "PartG",
  "211000": "e.V.",
  "213000": "VVaG",
  "221000": "GmbH",
  "221100": "GmbH",
  "221110": "GmbH",
  "221120": "gGmbH",
  "221200": "UG (haftungsbeschränkt)",
  "222100": "AG",
  "222110": "AG",
  "222120": "InvAG",
  "222200": "SE",
  "223000": "KGaA",
  "223100": "KGaA",
  "223211": "GmbH & Co. KGaA",
  "223221": "AG & Co. KGaA",
  "251000": "eG",
  "252000": "SCE",
  "293100": "Ltd.",
  "340000": "GmbH i.G.",
  "350000": "UG i.G.",
  "411000": "e.K.",
  "411100": "e.K.",
  "411200": "e.K.",
};

/** reg.status-rechtstraeger v2.0: entity status codes from the SI extract. */
export const STATUS_CODES: Record<string, "active" | "inactive"> = {
  "001": "active", // aktiv
  "002": "inactive", // gelöscht
  "003": "inactive", // in Abwicklung
  "004": "inactive", // insolvent
  "005": "inactive", // verschmolzen auf nicht eingetragenen Rechtsträger
};

/** Register types the portal's search form accepts. */
export const REGISTER_TYPES = ["HRA", "HRB", "GnR", "PR", "VR", "GsR"] as const;
export type RegisterType = (typeof REGISTER_TYPES)[number];

export function isRegisterType(v: string): v is RegisterType {
  return (REGISTER_TYPES as readonly string[]).includes(v);
}
