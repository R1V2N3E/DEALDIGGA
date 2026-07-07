import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import * as schema from "./schema";

export type DB = BetterSQLite3Database<typeof schema>;

const globalForDb = globalThis as unknown as { __dealdiggaDb?: DB };

function createDb(): DB {
  // DEALDIGGA_* is canonical since the F-10 rename; DEALSCOUT_* kept as fallback
  // for existing env files. The default filename stays dealscout.db on purpose:
  // existing installs and the running servers point at it.
  const dbPath =
    process.env.DEALDIGGA_DB_PATH ??
    process.env.DEALSCOUT_DB_PATH ??
    path.join(process.cwd(), "data", "dealscout.db");
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const sqlite = new Database(dbPath);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  return db;
}

/** Singleton across Next.js dev HMR reloads. */
export function getDb(): DB {
  if (!globalForDb.__dealdiggaDb) {
    globalForDb.__dealdiggaDb = createDb();
  }
  return globalForDb.__dealdiggaDb;
}

export { schema };
export function nowIso(): string {
  return new Date().toISOString();
}
