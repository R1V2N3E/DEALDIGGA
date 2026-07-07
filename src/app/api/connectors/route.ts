import { NextResponse } from "next/server";
import { CONNECTORS } from "@/connectors";

export const maxDuration = 60;

export async function GET() {
  const results = await Promise.all(
    CONNECTORS.map(async (c) => {
      let health = { ok: false, detail: "health check failed" };
      try {
        health = await c.health();
      } catch (err) {
        health = { ok: false, detail: err instanceof Error ? err.message : "unreachable" };
      }
      return {
        id: c.id,
        name: c.name,
        description: c.description,
        countries: c.searchCountries,
        capabilities: c.capabilities,
        docsUrl: c.docsUrl,
        health,
      };
    }),
  );
  return NextResponse.json({ connectors: results });
}
