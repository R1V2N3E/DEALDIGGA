---
name: db-schema-change
description: >-
  Workflow for changing the DealDigga database schema with Drizzle ORM on
  SQLite — editing src/db/schema.ts, generating and applying migrations, and
  SQLite-specific gotchas (table recreates, enums, timestamps, JSON columns,
  foreign keys). Use when adding or altering tables or columns, running
  db:generate or db:migrate, or debugging Drizzle or SQLite migration issues.
---

# Database Schema Change (Drizzle + SQLite)

Schema lives in `src/db/schema.ts`. Generated SQL migrations live in `drizzle/` and are never edited by hand. Add or alter tables only for your own domain; changes to shared tables must be additive and flagged in your summary.

## Workflow

1. Read `src/db/schema.ts` and the newest migration in `drizzle/` first — another agent may have changed them since your last look.
2. Edit the schema. Prefer additive changes: new tables, new nullable columns.
3. Generate: `npm run db:generate`.
4. Read the generated SQL in `drizzle/` before applying. For drops, renames, or type changes, drizzle-kit recreates the table (create new, copy rows, drop old, rename). Confirm the copy step selects every column you expect to keep — a bad recreate silently loses data.
5. Apply locally: `npm run db:migrate`.
6. Run `npm run typecheck` — schema types flow into every query call site.

If a generated migration is wrong and not yet applied or committed, remove it with `npx drizzle-kit drop` (never by deleting files manually). Once applied or committed, fix the schema and generate a follow-up migration instead.

## SQLite gotchas

- ALTER TABLE is limited (no type changes, restricted drops); nontrivial changes become table recreates — hence step 4.
- No enum type. Use `text('status', { enum: ['new', 'qualified', 'contacted'] })` backed by a TS union.
- Booleans: `integer('flag', { mode: 'boolean' })`.
- Timestamps: this repo stores ISO-8601 UTC strings in `text` columns (see the header comment in `src/db/schema.ts`) — stay consistent with that.
- JSON blobs (per-field provenance, score evidence): stored as `text` columns named `*_json` with the shape documented in a comment. Do not filter/sort on JSON blob contents in hot paths — promote frequently queried values to real columns.
- Foreign keys are not enforced unless the client sets `PRAGMA foreign_keys = ON`; check the client setup in `src/db/` before relying on cascades.
- Single-writer database: keep transactions short, batch ingestion writes; WAL mode helps concurrent read/write.
- Data migrations (backfills) that drizzle-kit cannot generate: `npx drizzle-kit generate --custom --name=<name>` creates an empty migration file for hand-written SQL (see `drizzle/0002_backfill_birth_year.sql`).
- New columns carry a data-classification comment when confidential (security charter §1.1.2).

## Repo reality (verified 2026-07)

- Scripts exist as agreed: `npm run db:generate` (`drizzle-kit generate`), `npm run db:migrate` (`drizzle-kit migrate`).
- Config: `drizzle.config.ts`; SQLite file at `DEALDIGGA_DB_PATH` (legacy `DEALSCOUT_DB_PATH` still read) or `./data/dealscout.db` (gitignored; the filename keeps the old name on purpose — live installs point at it).
- Client (`src/db/index.ts`): better-sqlite3 with WAL and `foreign_keys = ON`; migrations also auto-apply on first `getDb()` per process boot.
