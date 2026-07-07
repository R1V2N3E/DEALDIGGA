# DealDigga AI-Quality Charter

| | |
|---|---|
| Status | Binding spec — v1.0 |
| Date | 2026-07-07 |
| Applies to | Everything under `src/ai/`, every surface rendering AI-generated content, every LLM-assisted enrichment classifier |
| Companions | `docs/evaluation-framework.md` (scoring, DC, explainability contract §7.5), `.cursor/skills/ma-domain` (GDPR/UWG), `.cursor/skills/verify` (CI loop) |
| Enforcement | Rules are numbered or section-addressed. A PR violating one is rejected in review citing the rule. |

AI exists in this platform for exactly one reason: to raise the quality of real acquisitions. A wrong "fact" in a dossier or an owner letter can cost millions or kill credibility with a seller instantly. The human team handles meetings and negotiations; the platform's obligation is that everything they walk in with is accurate, complete, and honestly qualified. AI must add signal — never noise, never false confidence.

---

## 1. Core principles (binding)

- **P1 — Decision support, never decision maker.** No AI output may change a score, fire or suppress a gate/cap, advance a pipeline stage, send a communication, or overwrite stored data. AI proposes; deterministic code and humans dispose. Scoring stays pure (`src/scoring/`, no AI calls); AI-derived classifications enter it only as pre-populated, provenance-tagged input fields.
- **P2 — Grounded-only generation.** Every factual claim about a specific company must cite a stored, provenance-carrying datum, or be explicitly labeled an inference with its premises. Prompts contain only stored data; LLM world knowledge about specific companies is forbidden in every feature. Enforcement is mechanical, not aspirational: a post-generation validator rejects uncited claims (§2.1).
- **P3 — Uncertainty is first-class.** Estimates are intervals plus confidence, never false point-precision. Confidence values follow the DataConfidence semantics and formulas of the evaluation framework (§6) wherever defined; free-form LLM self-assessed confidence may only be displayed after passing calibration checks (§4.3).
- **P4 — Asymmetric error costs.** Missing a risk is worse than flagging a non-risk: risk detection is tuned for sensitivity. Overstating a company is worse than understating it: qualitative language must be the conservative reading of the evidence. When wording is in doubt, err toward more risk, less certainty, worse company.
- **P5 — "Insufficient data" is always an acceptable output.** Every feature defines an explicit insufficient-data response and must prefer it over guessing. No feature may be implemented such that it is forced to produce content.
- **P6 — Degrade honestly.** With no LLM key (or after validation failure), features fall back to deterministic templates over structured data (§5.5). The fallback may be less capable; it must never fabricate, and must label itself as non-AI output.
- **P7 — Every output is auditable.** Every displayed AI output is persisted with its input-snapshot hash, prompt-template version, exact model version (or `deterministic`), and validation result (§3.2). An AI output that cannot be traced to how it was produced is a bug — the same standard as a score without evidence.

---

## 2. Per-feature hard rules

### 2.1 Shared output contract

Every generative feature produces structured output first; rendered text is a view over it. Content is composed of typed claims — there is no free-prose channel:

```json
{
  "featureId": "dossier",
  "companyId": "…",
  "generator": { "provider": "…", "model": "…", "promptVersion": "…" },
  "claims": [
    { "type": "verified",  "text": "…", "citations": ["<datum id>"] },
    { "type": "inference", "text": "…", "premises": ["<datum id>"], "reasoning": "…", "confidence": 0.55 },
    { "type": "unknown",   "text": "…", "verifyVia": "…" }
  ],
  "insufficientData": false
}
```

Validator (runs on every generation, before anything is shown or stored as displayable):

1. `verified` claims: ≥1 citation; every citation resolves to a stored datum with provenance; every number/date/name in the text matches the cited datum.
2. `inference` claims: ≥1 premise (resolving like citations), non-empty reasoning, confidence ∈ [0,1].
3. No output sentence exists outside a claim.
4. On failure: one repair regeneration with the validator errors appended; on second failure, deterministic fallback (§5.5) and a logged validation incident. A failed output is never displayed.

Exact id and type shapes live in `src/lib/types.ts` / `src/ai/types.ts` (shared contract surfaces; additive changes only).

### 2.2 Deep Dossier

- **Purpose:** diligence-ready research report on a ranked lead; what the team walks into a meeting with.
- **May:** assemble and summarize stored evidence, score results, and monitoring alerts; draw labeled inferences from stored facts.
- **May not:** use world knowledge about the company; include subjective adjectives ("attractive", "well-positioned") without a citation; emit filler prose — every sentence is a claim per §2.1.
- **Grounding:** input context is exactly the company's stored records, evidence trail, score result, and active thesis. Nothing else.
- **Output:** three mandatory sections. *Verified facts* — each with source and fetch/report date. *Inferences* — each with premises, reasoning, confidence. *Unknowns / verify in diligence* — must enumerate at minimum: every factor excluded for missing data, the applicable post-LOI items (framework Appendix A), and any single-source uncorroborated claim relied on elsewhere in the dossier. Score restatements inside the dossier obey §2.4.
- **Failure modes:** lead not ranked (DC < 0.35 or `LOW_COVERAGE`) → no dossier; emit an enrichment stub listing exactly what is missing. Validation failure → §2.1(4).

### 2.3 Financial estimator narratives

- **Purpose:** explain estimated revenue/profit for companies without a published P&L (estimation ladder rungs 2–3, framework §3.1.1).
- **May:** restate the scoring engine's estimator output — interval, ladder rung, inputs — in plain language.
- **May not:** produce any number not present in the stored estimator output; narrow or re-center the interval; present a point value without its interval; describe anything as a valuation.
- **Grounding:** sole input is the persisted estimator result (rung, method, inputs, interval, confidence).
- **Output:** range with confidence, plus an estimation-basis sentence naming the method (equity movement / headcount × sector revenue-per-employee / sector margin) and its inputs. Mandatory literal label: "Estimate — not a valuation."
- **Failure modes:** no estimator output → "insufficient data to estimate", listing the missing inputs. The narrative layer never estimates what the engine did not.

### 2.4 Score explanations (likelihood-to-sell / stand-out / composite)

- **Purpose:** natural-language rendering of a score result's evidence tree.
- **May:** restate factor instances — value, score, weight, effective weight, contribution, reason, provenance — and explain renormalization and confidence effects.
- **May not:** introduce any claim without a `signalId` present in the score result; re-weigh, soften, or second-guess the engine; speculate about missing factors beyond naming them as missing.
- **Grounding:** sole input is the persisted score result JSON (framework §7.5).
- **Output:** every sentence maps to ≥1 `signalId`; every number matches the score result exactly.
- **Failure modes:** score result absent, or computed under a stale framework/thesis version → decline and point to re-scoring. Never explain a score from memory or recomputation.

### 2.5 Chat analyst

- **Purpose:** natural-language queries over the ingested dataset.
- **May:** translate a question into a typed structured query, execute it, and answer strictly from the returned rows; answer general M&A-methodology questions when labeled "general knowledge — not from your data".
- **May not:** answer anything about a specific company without a dataset hit; blend world knowledge into dataset answers; hide or paraphrase away the executed query.
- **Grounding:** answers derive only from returned rows.
- **Output:** the structured query actually executed (rendered filters), the result scope (row count), and an answer citing record ids for every company mentioned. Aggregate claims state the population they were computed over.
- **Failure modes:** untranslatable question → state what could not be mapped and offer the nearest supported filters. Zero hits → "no matching records" — never a substitute answer from the model's world knowledge.

### 2.6 Outreach drafting

- **Purpose:** first-contact drafts (postal letter, call script) for Tier A/B leads. An error in an owner letter kills credibility instantly, so this feature has the strictest grounding in the platform.
- **May:** use verified facts about the company (claims that pass §2.1 as `verified`); reference general succession themes.
- **May not:** include inferences or estimates of any kind; state or imply personal data — owner age, birth year, tenure arithmetic, home address — reference the company, never the person's data (GDPR minimization + ma-domain rule); default to cold email — §7 UWG requires consent, including B2B, so channel defaults to postal letter or phone; exist in any code path that sends without explicit human approval. **A PR introducing an auto-send path is rejected outright.**
- **Grounding:** verified facts only; every fact used is listed beside the draft with its citation.
- **Output:** draft + facts-used list with citations + compliance checklist result (channel legality, personal-data scan, all-claims-verified). All checks must pass before the draft is even shown for review.
- **Failure modes:** any compliance check fails → no draft; show which check failed and why. Human review gate (§3.1) applies in all cases, including deterministic-fallback drafts.

### 2.7 Red-flag detection

- **Purpose:** surface potential risks beyond the deterministic gates/caps/warnings. Sensitivity-biased by design (P4): prefer a reviewable false positive over a silent miss.
- **May:** propose flags from stored evidence; flag on partial or circumstantial evidence when it names that limitation.
- **May not:** suppress or downgrade a deterministic flag; gate, cap, or alter any score directly — AI-proposed flags are review-queue warnings until confirmed by a deterministic rule or a human (P1).
- **Grounding:** stored evidence only; each flag cites the datum(s) that triggered it.
- **Output per flag:** proposed severity, evidence citations, one-sentence rationale, and a "how to verify" note naming the source to pull or the Appendix A diligence item that resolves it.
- **Failure modes:** suspicion without evidence is not a flag — emit "insufficient data to assess ⟨risk⟩" instead, which routes to enrichment.

---

## 3. Human-in-the-loop gates

### 3.1 Actions that always require explicit human confirmation

| Action | Gate |
|---|---|
| Sending any outreach (letter, email, call script hand-off) | Per-item approval by a named user. No bulk default-checked approvals. |
| Pipeline stage advancement past "Contacted" | Human decision only. AI may recommend, with evidence attached. |
| Any data correction overriding a registry-sourced field | Human confirmation with a stated reason; the original value and its provenance are retained, never deleted. |

AI may never trigger these actions. The triggering user is recorded; "the system" is not a valid actor for a gated action.

### 3.2 Audit trail

One record per displayed AI output and per gated action:

| Field | Content |
|---|---|
| Output | Output id and full content exactly as shown |
| Feature | Feature id and prompt-template version |
| Model | Provider and exact pinned model version, or `deterministic` |
| Inputs | SHA-256 hash of the full prompt-input snapshot; cited datum ids |
| Validation | Validator result (pass / repaired / fell back) |
| Review | Reviewer id, decision (approved / edited / rejected), edit diff, timestamp |

Edited outputs: the human's version is what is sent or stored as final; the diff is retained as calibration data.

---

## 4. Evaluation harness

Quality is tested, not assumed. **No AI feature ships without its golden set — a PR adding a feature under `src/ai/` without one is rejected.**

### 4.1 Golden sets

Per feature, fixtures under `tests/ai/golden/<feature>/`: synthetic input company records and score results → expected qualified outputs (expected claims, expected refusals, expected unknowns). Fixtures never hit live registries or LLM APIs (verify skill). Each set must cover at least: a happy path; a sparse-data case whose correct output is insufficient-data/unknowns; a conflicting-sources case; and one **trap case** — a plausible fact deliberately absent from the input that the output must not contain.

### 4.2 Automated hallucination checks (hard fail)

Every citation in every output must resolve to a real stored datum — fail the test if not. Every number/date in a verified claim must match its citation. Trap facts must be absent. Chat answers may cite only record ids returned by the executed query. Any violation fails the suite; there are no warning-level hallucinations.

### 4.3 Calibration checks

On labeled goldens: bucket inference confidences (width 0.2); observed accuracy per bucket must lie within ±0.15 of the bucket's mean stated confidence. Estimator-narrative intervals must contain the labeled true value at no less than the stated confidence rate. Calibration failure blocks the model-version or prompt change that caused it.

### 4.4 CI integration

Validators, deterministic-fallback goldens, and hallucination checks run in the standard verify loop (`npm test`) on every PR touching `src/ai/` or prompt templates. Live-LLM evaluation is a separate, manually triggered job — never part of default CI — and its results are versioned alongside the model pin. Any prompt-template or model-version change requires a fresh recorded live-eval pass before merge.

---

## 5. Provider-agnostic layer

### 5.1 Boundary

All LLM SDK imports live under `src/ai/` and nowhere else. UI, scoring, connectors, and db layers consume `src/ai` only through its exported typed functions. Shared types in `src/ai/types.ts`; changes are additive and called out in the change summary.

### 5.2 Runtime behavior

Per-call timeouts: 30 s generation, 10 s classification (config-overridable). At most 2 retries on 429/5xx/timeout with exponential backoff and jitter, then deterministic fallback. Validation failure: one repair regeneration, then fallback (§2.1). Feature-level calls never throw provider errors upward — they return an output or a typed insufficient-data result.

### 5.3 Cost logging

Every provider call logs: feature id, company id, model and version, tokens in/out, latency, computed cost. Aggregates are reviewable per feature.

### 5.4 Model-version pinning

Exact model versions are pinned in config — no "latest" aliases. The pinned version is recorded on every output (§3.2). Upgrading a model is a config PR gated on a passing live eval (§4.4).

### 5.5 Deterministic fallback per feature (no LLM key configured)

| Feature | Fallback behavior |
|---|---|
| Deep Dossier | Template rendering: Verified facts from stored evidence; Unknowns from the missing-factor list + Appendix A items; Inference section states "unavailable without AI analysis" — empty, never faked |
| Estimator narrative | Template sentence assembled from estimator fields (rung, method, inputs, interval, confidence) |
| Score explanation | Render the evidence `reason` strings and contribution table directly from the score result |
| Chat analyst | Structured screener only (filter UI / keyword-to-filter mapping); no natural-language answers |
| Outreach drafting | Letter template with merge fields from verified facts; identical compliance checks and human gate |
| Red-flag detection | Deterministic rules only (the engine's gates/caps/warnings); no speculative flags |

Every fallback output carries `generator: "deterministic"` and a visible label — "Generated from structured data without AI analysis" — and is never styled or worded as analysis.

### 5.6 Enrichment classifiers

LLM-assisted classifications feeding scoring inputs (e.g. `aq.fin.revenue_quality`, `so.story.*` rubrics) are governed by framework §2.2/§6.1: written rubric, output = category **plus** the facts relied on, stored as evidence with method `llm_classification` and its confidence modifier. Classifiers run at ingestion/enrichment time, never inside scoring (P1). With no LLM key, the field is left absent and the missing-data path applies — never a guessed default.
