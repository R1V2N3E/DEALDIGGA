import { defineConfig } from "drizzle-kit";

export default defineConfig({
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dialect: "sqlite",
  dbCredentials: {
    // DEALDIGGA_* is canonical since the F-10 rename; DEALSCOUT_* kept as
    // fallback. The db filename keeps the old name on purpose (live installs).
    url: process.env.DEALDIGGA_DB_PATH ?? process.env.DEALSCOUT_DB_PATH ?? "./data/dealscout.db",
  },
});
