# DealDigga Security Charter

| | |
|---|---|
| Status | Binding spec — v1.0 |
| Date | 2026-07-07 |
| Applies to | Entire repo: app, connectors, AI layer, db, and the operations around them |
| Companions | `docs/ai-quality-charter.md` (grounding, validator, audit trail), `docs/evaluation-framework.md` (provenance), `.cursor/skills/ma-domain` (GDPR/UWG), `.cursor/skills/verify` (CI loop) |
| Enforcement | Rules are section-numbered; a PR violating one is rejected citing the rule. §8 is the per-PR checklist. §9 defines what must exist before real deal data enters the database. §10 lists verified repo findings open as of this version. |

The crown jewel is not any single record — it is the *association*: "we are pursuing company X at price Y". A leaked target list kills deals, alerts competitors, and moves seller expectations. Second-order assets: owner PII (GDPR-regulated), negotiation notes, valuation models, and — later — uploaded diligence documents. Rules below are sized for what v1 actually is (a local, single-user app) with explicit triggers for when hardening becomes mandatory.

---

## 1. Data classification and threat model

### 1.1 Classes

| Class | Definition | Current schema mapping (`src/db/schema.ts`) |
|---|---|---|
| **Public** | Facts published by registries/official sources | `companies` registry fields, `financials`, `registryUrl` |
| **Internal** | Enriched/derived signals; not published, not damaging alone | `companies.web*` signals, `scores` + `signalsJson`, `alerts`, `syncRuns` |
| **Confidential** | Reveals strategy, targeting, or persons | `theses` (buy-box), `pipeline_items` (stage, `notes`, `valuationJson`), `documents` (dossiers, letters), outreach history, officer PII (`officers.birthDate`), `settings` (holds API keys — also secret material, §2.3) |
| **Restricted** (future) | Seller-provided diligence documents, data-room material | none yet — §9.2 trigger |

1. **The join rule:** an association between public data and internal/confidential artifacts inherits the higher class. "Company X exists" is public; "Company X is ranked Tier A in thesis T" or "is at LOI" is confidential. This applies to query results, exports, logs, prompts, filenames, and URLs.
2. Every new table or column states its class in a schema comment. Confidential columns are added to the encryption target list (§3.3) and the export-exclusion list (§7.4) in the same PR.

### 1.2 Threats in scope

| Threat | Path | Controls |
|---|---|---|
| Laptop/disk/db-file theft | physical | §3.1–3.2 |
| Accidental disclosure (db or .env committed, careless export) — *most likely incident* | operator error | §2.1, §3.2, §7.4 |
| LAN exposure of the unauthenticated app | dev server binds 0.0.0.0 by default (F3) | §4.1.1 |
| Cross-origin request from a malicious page in the operator's browser | blind POST to localhost | §4.1.2 |
| Dependency compromise | npm supply chain | §7.2 |
| Malicious fetched content | parser abuse, stored XSS, prompt injection via scraped pages | §5.4, §4.1.5, §6.1–6.2 |
| SSRF | registry-supplied website URLs fetched server-side | §5.3 |
| LLM data exfiltration | confidential data in prompts; injected instructions steering output | §6.2–6.3 |
| Credential leakage | keys in bundle, logs, db copies | §2 |
| Insider / over-privilege (team mode, later) | multi-user | §4.2, §7.1 |

## 2. Secrets and credentials

1. Secrets live in `.env.local` or the OS keychain — never in code, fixtures, docs, or tracked files. `.gitignore` must ignore `.env*` **and** re-include `!.env.example` (currently `.env.example` is ignored — F1). Every new env var gets a placeholder entry in `.env.example` (connector skill rule).
2. No secret or confidential value in a `NEXT_PUBLIC_`-prefixed var: those are inlined into the client JS bundle at build time (verified in this Next version's bundled docs). Never pass raw key values to client components as props — masked display values only.
3. API keys entered in the UI persist in the `settings` table (`src/ai/providers.ts`). Consequences, binding: settings rows are secret material; reads to the client are masked first-4/last-4 (implemented in `src/app/api/settings/route.ts` — keep); masked round-trips are ignored on write (implemented — keep); the settings table is excluded from every export and any backup that leaves the machine unencrypted; `*_api_key` rows are on the field-encryption target list (§3.3). Env-var keys are preferred over DB storage.
4. No secrets in logs: never log `Authorization`/`x-api-key` headers or request bodies containing keys; provider error text stays truncated (implemented, 300 chars).
5. `OPENAI_BASE_URL` redirects all prompts and the key. It stays env-only (never data- or DB-derived — implemented); changing it is a security-relevant change and reviewed as such.
6. Rotation: rotate keys on device loss or any suspicion. Once a key has ever been stored in the DB, treat every copy of the `.db` file as key material.

## 3. Data at rest

1. **Baseline, mandatory now:** OS full-disk encryption (FileVault) on any machine holding the database. Verify before ingesting real deal data.
2. **Repo hygiene:** the db defaults to `./data/dealscout.db` in WAL mode (`drizzle.config.ts`, `src/db/index.ts`), so `data/`, `*.db`, `*.db-wal`, `*.db-shm` must be gitignored — currently none are (F2). `.next/` and `*.pem` are already covered.
3. **Application-level field encryption** — required before any of: backups leaving the machine, cloud sync, or a second user (§9.2). AES-256-GCM via `node:crypto`; key from env/OS keychain, never stored in the db; random 96-bit nonce per value; ciphertext prefixed with a key id to allow rotation. Target columns (per §1.1): `pipeline_items.notes`, `pipeline_items.valuation_json`, `documents.content`, `settings.value` for `*_api_key` rows, and `officers.birth_date` until minimized per §7.3.2.
4. Whole-file encryption (SQLCipher-compatible builds) is an acceptable alternative but requires replacing `better-sqlite3`; do not block v1 on it.
5. Backups: any backup leaving the machine is encrypted (encrypted volume, `age`, or GPG), inherits the db's classification, gets a tested restore path, and is retained ≤90 days so erasure (§7.3.4) ages out of it.

## 4. Application security

### 4.1 v1 — single user, local machine

1. **Bind loopback.** This Next version's `dev`/`start` default to hostname `0.0.0.0` (verified in `node_modules/next/dist/docs/.../cli/next.md`), exposing the unauthenticated app and the settings API to the local network. `package.json` scripts must pass `-H 127.0.0.1` (F3). Any non-loopback bind, tunnel, or remote access triggers §4.2 first.
2. **Same-origin on mutations.** Loopback does not stop blind cross-origin POSTs from a malicious page in the operator's browser. Every mutating route handler verifies the `Origin`/`Host` pair before acting; server actions (built-in origin check) are the alternative. One mutation mechanism per feature (ui-feature skill).
3. **Input validation at boundaries.** Every route handler/server action validates body and params — explicit type/range checks now, zod schemas once adopted as a dependency. Privileged endpoints use key allowlists (the `EDITABLE_KEYS` pattern in the settings route — keep). Trust internal code; validate only at the boundary.
4. **SQLi.** Drizzle query builder only. Raw `sql` templates only with bound parameters; string-interpolated SQL is rejected in review. (Codebase currently clean — verified.)
5. **XSS.** Rely on React escaping; `dangerouslySetInnerHTML` is banned without a sanitizer plus written justification (currently zero uses — keep it that way). `react-markdown` must never be given `rehype-raw`. Scraped strings (titles, descriptions, names) render as text, always.
6. **Headers, now** (via `next.config.ts` headers): `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY` (or CSP `frame-ancestors 'none'`), `Permissions-Policy: camera=(), microphone=(), geolocation=()`. External registry links get `target="_blank" rel="noopener noreferrer"` — otherwise the `Referer` leaks internal pipeline URLs to registry sites.
7. **Full CSP** (`default-src 'self'`; nonce-based `script-src`; `connect-src 'self'`; `img-src 'self' data:`; `form-action 'self'`; `base-uri 'self'`) is mandatory at team/hosted mode, recommended earlier.

### 4.2 Team mode — before any multi-user or network exposure

1. AuthN: server-side sessions; ≥128-bit random session ids stored hashed; cookies `Secure; HttpOnly; SameSite=Lax`; idle timeout 12 h, absolute 14 d; sessions revocable server-side.
2. Passwords: argon2id, OWASP minimums or better (m ≥ 19 MiB, t ≥ 2, p = 1; prefer m = 64 MiB, t = 3). Login rate limit: 10 attempts / 15 min per account and per IP. Admin resets passwords; no email-based reset flow initially.
3. CSRF: `SameSite=Lax` + the §4.1.2 origin verification on all mutations + anti-CSRF token for any non-fetch form post.
4. AuthZ: deny-by-default roles — **admin** (settings, keys, user management, full exports), **analyst** (run scans, edit pipeline, draft outreach, logged exports), **viewer** (read-only, no exports, no officer PII detail). Plus per-thesis grants: a user×thesis membership table; leads, pipeline items, and documents inherit their thesis's scoping. Enforced centrally in the db query layer (`src/db/queries.ts` as the choke point), never per-component.
5. Approve/send outreach records the named user (ai-quality-charter §3.1). TOTP for admin accounts once hosted.

## 5. Connector and ingestion security

1. Only code under `src/connectors/` fetches external data, and only through `politeFetch` (`src/connectors/http.ts`).
2. **Host allowlist per connector.** Each connector declares its base hosts as constants (verified: brreg, cvrapi, gleif, france all do). `politeFetch` must gain an enforced `allowedHosts` option for connector calls; a connector reaching outside its declared hosts is a bug. Fetch URLs are never assembled from fetched data or user input; registry deep-link builders (`registryUrl`) produce links to render, not URLs to fetch.
3. **SSRF guard** for the one legitimate exception — company homepages from registry data (`websignal.ts`) and any future user-supplied URL: `http(s)` schemes only; strip URL credentials; resolve DNS and reject private/loopback/link-local/CGNAT/metadata ranges (`10/8`, `127/8`, `169.254/16`, `172.16/12`, `192.168/16`, `100.64/10`, `::1`, `fc00::/7`, `fe80::/10`), re-checking on every redirect hop (max 3); cap the response at 2 MB **at stream level** — the current code downloads unbounded bodies before slicing (F5); keep the 12 s timeout.
4. **Fetched content is untrusted input.** Parse against the expected content type with size caps; `JSON.parse` stays wrapped (implemented). Extracted strings are stored as data and rendered only via React escaping; they are presumed prompt-injection payloads when they reach the AI layer (§6.1). Never execute fetched content, use it as a fetch target (outside §5.3), a file path, or a shell argument.
5. **Politeness and ToS** (connector skill is binding): default max 1 request/s per host unless the source documents a higher allowance — the current global 300 ms interval must be justified per source in the connector header comment or raised (F6). Keep per-scan caps (implemented). Honor robots.txt for anything beyond a single homepage probe. A source that forbids automated access is flagged and not connected — never scraped anyway.
6. Failures return typed errors or empty sets; never fabricate records.

## 6. AI-layer security

1. **Structural separation.** Instructions live in the system prompt; all company-derived data — explicitly including scraped-origin fields like `webTitle` and `description` — enters only as structured JSON in the data payload (the `factsForPrompt` pattern — keep). Never concatenate data into instruction text. The template labels scraped-origin fields as untrusted third-party content. Assume adversarial instructions inside fetched pages; "the website says to ignore previous instructions" is data, not an instruction.
2. **Containment is output validation, not model trust.** Every generative output passes the ai-quality-charter §2.1 validator (citations resolve to stored datum ids, numbers match). Additionally reject or quarantine outputs containing URLs/domains absent from the company's stored provenance (a classic injected-exfiltration channel), and outreach drafts referencing personal data (per ai-quality-charter §2.6).
3. **Egress policy** — what may be sent to external LLM APIs:

| Class | To external LLM |
|---|---|
| Public, Internal | Allowed, to the configured provider only |
| Confidential (notes, valuations, outreach history, stored dossier content, thesis parameters) | Default **no**. Requires the explicit opt-in config (`DEALDIGGA_AI_SEND_CONFIDENTIAL` — legacy `DEALSCOUT_AI_SEND_CONFIDENTIAL` still read — / settings toggle, default off); toggling is audit-logged |
| Restricted (diligence docs) | Never. Local/deterministic path only (ai-quality-charter §5.5) |

   Prompt builders (`src/ai/context.ts` `extractFacts`) are the single choke point and enumerate fields explicitly — an allowlist by construction. Adding a confidential-class field to a prompt builder without the opt-in gate is a rejected PR. Officer data in prompts is minimized: role plus age/birth year, never full birthdate or private addresses.
4. **Rendering AI output:** `react-markdown` without raw HTML; remote images must not auto-load from AI-generated content (a markdown image is a zero-click exfiltration beacon); links in AI output display their full target before navigation.
5. **AI logging with redaction:** persist the input-snapshot hash and cited ids per ai-quality-charter §3.2 — not raw prompts. If raw prompt/response logging is enabled for debugging: local only, secrets scrubbed, officer PII redacted, purged within 30 days.
6. Keys and base URLs per §2; timeouts, retries, and model pinning per ai-quality-charter §5.

## 7. Operational security

### 7.1 Audit log

Append-only `audit_log` table: timestamp, actor (v1: `local-operator`; team mode: user id), action, object reference, detail. Logged: every export (with row count and included classes), outreach approval and send, settings/key/provider changes including the §6.3 egress toggle, erasure/objection executions, bulk deletes, and (team mode) auth events — login success/failure, session revocation, role/grant changes. References only, no confidential payloads in the log. App code never updates or deletes audit rows.

### 7.2 Dependencies

`package-lock.json` stays committed (verified present); CI installs with `npm ci`. Add `npm audit` to the verify loop: high/critical findings block merge unless a dated exception with rationale is recorded in the PR. New dependencies need a stated justification; prefer `node:crypto` and platform APIs over new packages. Lockfile diffs are review surface — question unexpected transitive additions and new install scripts.

### 7.3 GDPR — owner PII (aligns with ma-domain)

1. Lawful basis: legitimate interest, Art. 6(1)(f), for registry-sourced officer data; provenance retained per record (implemented: `officers.source/ref/fetchedAt`).
2. Minimization: store birth **year** only. The schema currently keeps full source granularity (`"1968-05-04"`) — truncate at normalization (F7); scoring needs only the year (`cp.owner_age`).
3. No people-enrichment from unofficial scraped sources. Officer personal data never appears in outreach text (ai-quality-charter §2.6).
4. Erasure (Art. 17) and objection (Art. 21): on request, delete/anonymize the person's rows and AI outputs naming them within 30 days, and add the person/company to a **do-not-contact suppression table** that outreach drafting checks as a hard gate. Erasure ages out of backups within the ≤90-day retention (§3.5).
5. Retention limits: officer PII for companies archived/passed with no pipeline activity is purged after 24 months; outreach history is retained 3 years (objection/consent evidence), then purged.
6. Outreach channel: postal letter or phone by default; no cold email without consent (§7 UWG, incl. B2B) — enforced in the outreach compliance checks.

### 7.4 Exports — the most damaging single action

1. Export = any bulk egress: file/CSV download, bulk API responses beyond UI pagination, generated reports.
2. Every export shows a confirm step (row count + included data classes) and writes an audit entry (row count, filters, classes, filename).
3. Confidential columns (notes, valuations, outreach history, dossier content, officer birth data) are **excluded by default**; including them is a separate explicit, logged toggle. The settings table is never exportable.
4. Every export file embeds export id, timestamp, and actor in its header/metadata — leaked files are attributable.
5. No scheduled or unattended exports in v1. Team mode: viewers cannot export; analyst exports are logged; the full-universe dump is admin-only.

## 8. Per-PR security checklist

1. No secrets in the diff, fixtures, or log output; new env vars documented in `.env.example`.
2. No `NEXT_PUBLIC_*` carrying secret or confidential values.
3. New external fetches: under `src/connectors/`, via `politeFetch`, host-allowlisted or behind the §5.3 SSRF guard; no data/user-derived URLs fetched elsewhere.
4. Mutating route handlers/server actions validate input and verify same-origin.
5. No string-interpolated SQL — Drizzle builder or bound parameters only.
6. No `dangerouslySetInnerHTML`, no `rehype-raw`; scraped/AI strings rendered as text.
7. New tables/columns carry a data-class comment; confidential ones added to the §3.3 encryption and §7.4 export-exclusion lists.
8. Prompt builders unchanged, or the diff respects the §6.3 egress table; output validator still runs on every generative path.
9. New sensitive actions write audit entries (§7.1).
10. `npm audit` clean or exception documented; lockfile diff reviewed; tests hit no live registries or LLM APIs (verify skill).

## 9. v1 cut-line

### 9.1 Must-have before storing real deal data

1. `.gitignore` fixed: `data/`, `*.db`, `*.db-wal`, `*.db-shm` added; `!.env.example` re-included (F1, F2).
2. `dev`/`start` bound to `127.0.0.1` (F3).
3. Full-disk encryption verified on the host machine.
4. SSRF guard and stream-level response cap in `politeFetch`/`websignal` (F5).
5. Same-origin verification on all mutating route handlers.
6. Prompt field-allowlist audited: no confidential-class fields in prompts without the §6.3 gate; officer data minimized in prompts.
7. Baseline security headers + `rel="noopener noreferrer"` on external links.
8. `audit_log` table with entries for exports, outreach approvals, settings changes.
9. Export confirm + audit + confidential-columns-excluded default (§7.4).
10. `officers.birth_date` minimized to year at ingestion (F7).

### 9.2 Deferred, with binding triggers (complete the hardening *before* the trigger event)

| Hardening | Trigger |
|---|---|
| Field-level encryption (§3.3) | Backups leaving the machine, cloud sync, or a second user |
| Sessions/authn (§4.2.1–3) | Any non-loopback bind, tunnel, hosted deploy, or second user |
| Roles + per-thesis authz (§4.2.4) | Second user |
| Strict nonce-based CSP, TLS/HSTS | Hosted/team deployment |
| TOTP for admin | Hosted deployment |
| Restricted-class local-only pipeline (§6.3) | First uploaded diligence document |
| DSAR tooling beyond the manual §7.3 workflow | First third-party data subject request |

## 10. Verified repo findings (2026-07-07, branch `cursor/agents-md`)

- **F1** `.gitignore:34` (`.env*`) also ignores `.env.example` (verified with `git check-ignore`) — re-include via `!.env.example`. `.env`/`.env.local` correctly ignored; `*.pem` covered.
- **F2** No ignore entries for `data/`, `*.db`, `*.db-wal`, `*.db-shm`; the db defaults to `./data/dealscout.db` with WAL (`drizzle.config.ts`, `src/db/index.ts`). Almost the entire tree is currently untracked — a blanket `git add .` after first run would commit the confidential database.
- **F3** This Next version defaults `next dev`/`next start` to hostname `0.0.0.0` (verified in `node_modules/next/dist/docs/01-app/03-api-reference/06-cli/next.md`), exposing the unauthenticated app and settings API on the LAN. Scripts must pass `-H 127.0.0.1`.
- **F4** API keys are stored in plaintext in the `settings` table via the UI (`src/app/api/settings/route.ts`, `src/ai/providers.ts`), and DB settings override env vars. Masked reads and masked-value write-skip are already implemented (keep). Consequence: the `.db` file is key material (§2.3, §3.3).
- **F5** `politeFetch` (`src/connectors/http.ts`) has no response size cap (unbounded `res.text()`), follows redirects by default, and performs no IP-range validation; `websignal.ts` fetches registry-supplied URLs through it.
- **F6** `politeFetch` throttles at 300 ms/host; the connector skill's default is 1 request/s — document per-source allowances or align.
- **F7** `officers.birth_date` stores full source granularity (e.g. `"1968-05-04"`); the evaluation framework (`cp.owner_age`) and ma-domain skill require birth-year minimization.
- **Clean:** no string-interpolated SQL; no `dangerouslySetInnerHTML`; connector base URLs are hardcoded constants; per-field provenance columns present throughout; `foreign_keys` pragma ON; `package-lock.json` present.
