import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import * as schema from "./schema";

export type DB = BetterSQLite3Database<typeof schema>;

const globalForDb = globalThis as unknown as { __dealscoutDb?: DB };

function createDb(): DB {
  const dbPath = process.env.DEALSCOUT_DB_PATH ?? path.join(process.cwd(), "data", "dealscout.db");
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
  if (!globalForDb.__dealscoutDb) {
    globalForDb.__dealscoutDb = createDb();
  }
  return globalForDb.__dealscoutDb;
}

export { schema };
export function nowIso(): string {
  return new Date().toISOString();
}
