import type { DB } from "@/db";
import type { BuyBox, DealScoreResult, NormalizedCompany } from "@/lib/types";
import { computeDeal, DEFAULT_DEAL_ASSUMPTIONS } from "@/lib/valuation";
import { formatMoney } from "@/lib/format";
import { INDUSTRY_PACKS } from "@/lib/nace";
import { aiMaySendConfidential, resolveAi } from "./providers";
import { extractFacts, factsForPrompt, type CompanyFacts } from "./context";

/**
 * AI features with two paths each: a live LLM (when a key is configured) and
 * a deterministic composer over the same extracted facts. Both are honest —
 * they only reference provenance-backed data.
 */

export interface GeneratedDoc {
  content: string;
  provider: string;
  model: string | null;
  live: boolean;
}

const eur = (n: number | undefined) => (n === undefined ? "n/a" : formatMoney(n, "EUR"));

// ---------------------------------------------------------------- dossier

function deterministicDossier(facts: CompanyFacts, score?: DealScoreResult, buyBox?: BuyBox): string {
  const lines: string[] = [];
  const profitBasis = facts.profitEur ?? facts.estimate
    ? facts.profitEur ?? (facts.estimate ? (facts.estimate.netIncomeLowEur + facts.estimate.netIncomeHighEur) / 2 : undefined)
    : undefined;
  const isEstimate = facts.profitEur === undefined && facts.estimate !== undefined;
  const multiple = buyBox?.maxMultiple ?? 4.5;

  lines.push(`# ${facts.name}`);
  lines.push("");
  lines.push(
    `**${facts.industry ?? "Unclassified industry"}** · ${facts.city ? `${facts.city}, ` : ""}${facts.countryLabel}` +
      (facts.ageYears !== undefined ? ` · ~${facts.ageYears} years old` : "") +
      (facts.employeesText ? ` · ${facts.employeesText}` : ""),
  );
  lines.push("");

  lines.push(`## Snapshot`);
  const snap: string[] = [];
  if (facts.legalForm) snap.push(`- Legal form: ${facts.legalForm}`);
  if (facts.status) snap.push(`- Registry status: ${facts.status}`);
  if (facts.incorporated) snap.push(`- Incorporated: ${facts.incorporated}`);
  if (facts.website) snap.push(`- Website: ${facts.website}`);
  if (facts.ownership) snap.push(`- Ownership: ${facts.ownership}`);
  if (facts.webNote) snap.push(`- Digital footprint: ${facts.webNote}`);
  if (snap.length === 0) snap.push("- Identity data only; enrich to fill this in.");
  lines.push(...snap, "");

  lines.push(`## Financial picture`);
  if (facts.financialYears.length > 0) {
    lines.push(`| Year | Revenue | Net income | EBITDA |`);
    lines.push(`|---|---|---|---|`);
    for (const y of facts.financialYears.slice(0, 4)) {
      lines.push(
        `| ${y.year} | ${y.revenue !== undefined ? formatMoney(y.revenue, y.currency) : "—"} | ${
          y.netIncome !== undefined ? formatMoney(y.netIncome, y.currency) : "—"
        } | ${y.ebitda !== undefined ? formatMoney(y.ebitda, y.currency) : "—"} |`,
      );
    }
    lines.push("");
    if (facts.profitEur !== undefined) {
      lines.push(
        `Latest sustainable profit basis: **${eur(facts.profitEur)}** (${facts.profitBasis}${
          facts.netMarginPct !== undefined ? `, ~${facts.netMarginPct}% net margin` : ""
        }).`,
      );
    }
  } else if (facts.estimate) {
    lines.push(
      `No filed accounts available. Benchmark estimate: revenue **${eur(facts.estimate.revenueLowEur)}–${eur(
        facts.estimate.revenueHighEur,
      )}**, net income **${eur(facts.estimate.netIncomeLowEur)}–${eur(facts.estimate.netIncomeHighEur)}**.`,
    );
    lines.push(`Basis: ${facts.estimate.basis}. Treat as a screening range, not diligence data.`);
  } else {
    lines.push(`No financial data or estimation basis yet — request accounts early in dialogue.`);
  }
  lines.push("");

  lines.push(`## Succession & sellability`);
  if (facts.officers.length > 0) {
    for (const o of facts.officers.slice(0, 8)) {
      lines.push(`- ${o.name} — ${o.role}${o.age !== undefined ? ` (~${o.age})` : ""}`);
    }
    if (facts.oldestExecAge !== undefined) {
      lines.push("");
      lines.push(
        facts.oldestExecAge >= 55
          ? `Key decision-maker is ~${facts.oldestExecAge}: squarely in the succession window. Lead the approach with continuity (team, name, local roots), not price.`
          : `Key decision-maker is ~${facts.oldestExecAge}: no age-driven succession pressure; a sale would need a different motive (health, partner exit, consolidation fatigue).`,
      );
    }
  } else {
    lines.push(`No officer data on record yet — run Enrich to pull registry leadership data.`);
  }
  if (score) {
    const cp = score.factors
      .filter((f) => f.dimension === "cp")
      .sort((a, b) => b.score - a.score);
    if (cp.length > 0) {
      lines.push("");
      lines.push(`Strongest close-probability evidence:`);
      for (const f of cp.slice(0, 3)) lines.push(`- ${f.reason} _(scores ${Math.round(f.score)}/100)_`);
    }
  }
  lines.push("");

  if (profitBasis !== undefined && profitBasis > 0) {
    const deal = computeDeal({ ...DEFAULT_DEAL_ASSUMPTIONS, profit: profitBasis, multiple });
    lines.push(`## Indicative valuation & structure${isEstimate ? " (on estimated profit)" : ""}`);
    lines.push(
      `At **${multiple.toFixed(1)}×** on ${eur(profitBasis)} profit: price ~**${eur(deal.price)}**.`,
    );
    lines.push(
      `- Financing sketch: ${eur(deal.bankDebt)} bank debt (${(DEFAULT_DEAL_ASSUMPTIONS.bankDebtPct * 100).toFixed(0)}%), ${eur(
        deal.sellerNote,
      )} seller note (${(DEFAULT_DEAL_ASSUMPTIONS.sellerNotePct * 100).toFixed(0)}%), **${eur(deal.equity)} equity check**`,
    );
    lines.push(
      `- Year-1 debt service ${eur(deal.annualDebtService)} → DSCR ~${deal.dscr.toFixed(2)}; cash-on-cash ~${(
        deal.cashOnCashReturn * 100
      ).toFixed(0)}%`,
    );
    lines.push(
      `- 5-year hold at ${DEFAULT_DEAL_ASSUMPTIONS.exitMultiple}× exit: equity at exit ~${eur(deal.equityAtExit)}, MOIC ~${deal.moic.toFixed(
        1,
      )}×${deal.irr !== null ? `, IRR ~${(deal.irr * 100).toFixed(0)}%` : ""}`,
    );
    lines.push("");
  }

  lines.push(`## Risks & open questions`);
  const risks: string[] = [];
  if (isEstimate || facts.financialYears.length === 0) risks.push("- Financials unverified — obtain 3 years of accounts + current trading.");
  if (score) {
    for (const f of score.flags.filter((x) => x.severity !== "warn").slice(0, 3)) {
      risks.push(`- ${f.severity === "gate" ? "Disqualifier" : "Score cap"}: ${f.detail}`);
    }
    for (const f of score.factors
      .filter((x) => x.dimension === "aq" && x.score < 50)
      .sort((a, b) => a.score - b.score)
      .slice(0, 3)) {
      risks.push(`- Weak quality signal: ${f.reason}`);
    }
  }
  risks.push("- Customer concentration, key-person dependency and contract terms are not visible in registry data — first-call questions.");
  if (facts.country !== "DE") risks.push(`- Verify cross-border deal mechanics for ${facts.countryLabel} (notary, works council, tax).`);
  lines.push(...risks, "");

  lines.push(`## Suggested next steps`);
  lines.push(`1. Enrich the record (officers, accounts, website signal) and re-score.`);
  lines.push(`2. Draft the owner letter (Outreach tab) — reference locality and continuity.`);
  lines.push(`3. If dialogue opens: NDA → 3y accounts → 60-minute owner call → indicative offer at your multiple.`);
  lines.push("");
  lines.push(
    `---\n_Data sources: ${facts.sources.join(", ") || "registry"}. Registry record: ${facts.registryUrl ?? "n/a"}. Deterministic dossier — add an LLM key in Settings for a narrative version._`,
  );
  return lines.join("\n");
}

export async function generateDossier(
  db: DB,
  nc: NormalizedCompany,
  score?: DealScoreResult,
  buyBox?: BuyBox,
): Promise<GeneratedDoc> {
  const client = resolveAi(db);
  const facts = extractFacts(nc);
  if (!client.live) {
    return {
      content: deterministicDossier(facts, score, buyBox),
      provider: "fallback",
      model: null,
      live: false,
    };
  }
  const system = `You are a rigorous M&A buy-side analyst for a searcher acquiring SMEs in Europe.
Write a concise acquisition dossier in Markdown. Use ONLY the facts provided; never invent numbers,
names or history. Where data is missing, say so and pose it as a diligence question. Structure:
Snapshot, Financial picture, Succession & sellability, Indicative valuation & structure,
Risks & open questions, Suggested next steps. Be specific and practical; keep it under 700 words.`;
  // Charter §6.3: buy-box parameters are confidential-class — external
  // providers only see them behind the explicit opt-in gate.
  const includeBuyBox = buyBox !== undefined && aiMaySendConfidential(db);
  const user = `Company facts and scoring evidence (JSON):\n${factsForPrompt(facts, score)}\n\nBuy-box context: ${
    includeBuyBox ? JSON.stringify(buyBox) : "none provided"
  }`;
  const content = await client.complete({ system, user, maxTokens: 2400 });
  return { content, provider: client.id, model: client.label, live: true };
}

// ---------------------------------------------------------------- letter

function deterministicLetter(facts: CompanyFacts): string {
  const hook = facts.ageYears !== undefined && facts.ageYears >= 15
    ? `a business built over ${facts.ageYears}+ years`
    : `what you have built`;
  const industry = facts.industry ? facts.industry.toLowerCase() : "your sector";
  const place = facts.city ?? facts.countryLabel;

  return [
    `Subject: ${facts.name} — a discreet, long-term enquiry`,
    ``,
    `Dear owner of ${facts.name},`,
    ``,
    `I am a private buyer acquiring established ${industry} companies, and I am writing to you directly — this is not a broker mailing, and there is no listing involved.`,
    ``,
    `${facts.name} stands out to me as ${hook} in ${place}${
      facts.employeesText ? `, with ${facts.employeesText.replace(" (registry band)", "")}` : ""
    }. Companies like yours rarely change hands publicly, which is exactly why I am reaching out personally.`,
    ``,
    `My intent is continuity: keeping the name, the team and the local relationships, with a handover shaped around your timeline — whether that is months or years away. I fund acquisitions conservatively and can be flexible on structure (including earn-outs or a gradual transition).`,
    ``,
    `If a conversation could ever be interesting — even just to understand what your company might be worth to a serious buyer — I would welcome 20 minutes by phone. Complete confidentiality goes without saying.`,
    ``,
    `With respect for what you have built,`,
    ``,
    `[Your name]`,
    `[Phone · Email]`,
    ``,
    `P.S. If now is not the time, feel free to keep this letter. My interest will not expire with a quarter.`,
    ``,
    `---`,
    `_Compliance note: postal letters to a company's registered address are the GDPR-safest first touch. If you email instead, use the company's published address, state your source of data (public registry), and honour opt-outs._`,
  ].join("\n");
}

export async function generateLetter(db: DB, nc: NormalizedCompany, score?: DealScoreResult): Promise<GeneratedDoc> {
  const client = resolveAi(db);
  const facts = extractFacts(nc);
  if (!client.live) {
    return { content: deterministicLetter(facts), provider: "fallback", model: null, live: false };
  }
  const system = `You write first-touch acquisition letters to SME owners in Europe on behalf of a serious
individual buyer. Tone: respectful, personal, zero broker-speak, no flattery inflation, no pressure.
Reference only provided facts (locality, industry, company age, team size). Never mention scores,
data scraping, or the owner's age. 180-260 words, plus a subject line. End with a short GDPR-aware
compliance note for the sender. Output plain text.`;
  const user = `Company facts (JSON):\n${factsForPrompt(facts, score)}`;
  const content = await client.complete({ system, user, maxTokens: 900 });
  return { content, provider: client.id, model: client.label, live: true };
}

// ---------------------------------------------------------------- NL query parsing

export interface ParsedQuery {
  countries?: string[];
  naceCodes?: string[];
  keywords?: string[];
  profitMinEur?: number;
  profitMaxEur?: number;
  employeesMin?: number;
  employeesMax?: number;
  ownerAgeMin?: number;
  interpretation: string;
}

const COUNTRY_ALIASES: Record<string, string> = {
  norway: "NO", norwegian: "NO", norge: "NO",
  france: "FR", french: "FR",
  germany: "DE", german: "DE", deutschland: "DE",
  austria: "AT", austrian: "AT",
  switzerland: "CH", swiss: "CH",
  denmark: "DK", danish: "DK",
};

function parseMoney(raw: string): number | undefined {
  const m = raw.replace(/[, ]/g, "").match(/^([\d.]+)(m|mio|million|k)?/i);
  if (!m) return undefined;
  const n = Number(m[1]);
  if (Number.isNaN(n)) return undefined;
  const unit = (m[2] ?? "").toLowerCase();
  if (unit.startsWith("m")) return n * 1_000_000;
  if (unit === "k") return n * 1_000;
  return n;
}

export function deterministicParseQuery(text: string): ParsedQuery {
  const lower = text.toLowerCase();
  const out: ParsedQuery = { interpretation: "" };
  const parts: string[] = [];

  const countries = new Set<string>();
  for (const [alias, code] of Object.entries(COUNTRY_ALIASES)) {
    if (lower.includes(alias)) countries.add(code);
  }
  for (const m of lower.matchAll(/\b(no|fr|de|at|ch|dk)\b/g)) {
    if (["no"].includes(m[1]) && !/\bin no\b|\bno\b(?=,|\s+(and|or)\b)/.test(lower)) continue; // avoid English "no"
    countries.add(m[1].toUpperCase());
  }
  if (countries.size > 0) {
    out.countries = [...countries];
    parts.push(`countries: ${out.countries.join(", ")}`);
  }

  const profitRange = lower.match(
    /(?:profit|earnings|net income|ebit(?:da)?)[^\d€$]{0,20}(?:between\s+)?([\d.,]+\s*(?:m|mio|million|k)?)\s*(?:(?:and|to|-|–)\s*([\d.,]+\s*(?:m|mio|million|k)?))?/,
  );
  if (profitRange) {
    const a = parseMoney(profitRange[1]);
    const b = profitRange[2] ? parseMoney(profitRange[2]) : undefined;
    const isMin = /at least|more than|over|>|minimum|\+/.test(lower);
    if (a !== undefined && b !== undefined) {
      out.profitMinEur = Math.min(a, b);
      out.profitMaxEur = Math.max(a, b);
    } else if (a !== undefined) {
      out.profitMinEur = isMin ? a : a * 0.6;
      out.profitMaxEur = isMin ? undefined : a * 1.6;
    }
    if (out.profitMinEur !== undefined) {
      parts.push(
        `profit ${out.profitMaxEur !== undefined ? `€${out.profitMinEur / 1e6}M–€${out.profitMaxEur / 1e6}M` : `≥ €${out.profitMinEur / 1e6}M`}`,
      );
    }
  }

  const emp = lower.match(/(\d+)\s*(?:-|to|–)\s*(\d+)\s*(?:employees|staff|people|fte)/);
  const empMin = lower.match(/(?:at least|more than|over|>)\s*(\d+)\s*(?:employees|staff|people|fte)/);
  if (emp) {
    out.employeesMin = Number(emp[1]);
    out.employeesMax = Number(emp[2]);
    parts.push(`${out.employeesMin}–${out.employeesMax} employees`);
  } else if (empMin) {
    out.employeesMin = Number(empMin[1]);
    parts.push(`≥ ${out.employeesMin} employees`);
  }

  const age = lower.match(/owner[^\d]{0,20}(\d{2})\s*\+|\bover\s+(\d{2})\b|older than\s+(\d{2})/);
  if (age) {
    const v = Number(age[1] ?? age[2] ?? age[3]);
    if (v >= 40 && v <= 90) {
      out.ownerAgeMin = v;
      parts.push(`owner ${v}+`);
    }
  }

  const packs = INDUSTRY_PACKS.filter((p) =>
    p.keywords.some((k) => lower.includes(k)) || lower.includes(p.label.toLowerCase()),
  );
  if (packs.length > 0) {
    out.naceCodes = [...new Set(packs.flatMap((p) => p.naceCodes))];
    out.keywords = [...new Set(packs.flatMap((p) => p.keywords.slice(0, 3)))];
    parts.push(`industry: ${packs.map((p) => p.label).join(", ")}`);
  } else {
    const nace = [...lower.matchAll(/\b(\d{2}\.\d{1,2})\b/g)].map((m) => m[1]);
    if (nace.length > 0) {
      out.naceCodes = nace;
      parts.push(`NACE: ${nace.join(", ")}`);
    }
  }

  out.interpretation = parts.length > 0 ? `Interpreted as ${parts.join(" · ")}` : "Could not extract structured filters — showing keyword search instead.";
  if (parts.length === 0) {
    const words = text.split(/\s+/).filter((w) => w.length > 3).slice(0, 3);
    if (words.length > 0) out.keywords = words;
  }
  return out;
}

export async function parseQuery(db: DB, text: string): Promise<ParsedQuery> {
  const client = resolveAi(db);
  if (!client.live) return deterministicParseQuery(text);
  try {
    const system = `Convert an M&A target search request into JSON filters. Fields (all optional):
countries (ISO-3166 alpha-2 array; supported: NO, FR, DE, AT, CH, DK), naceCodes (NACE prefix strings),
keywords (array, in relevant local languages when useful), profitMinEur, profitMaxEur, employeesMin,
employeesMax, ownerAgeMin, interpretation (one short human sentence describing the parse).
Return only JSON.`;
    const raw = await client.complete({ system, user: text, json: true, maxTokens: 500 });
    const jsonText = raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1);
    const parsed = JSON.parse(jsonText) as ParsedQuery;
    if (!parsed.interpretation) parsed.interpretation = "Parsed by AI";
    return parsed;
  } catch {
    return deterministicParseQuery(text);
  }
}
