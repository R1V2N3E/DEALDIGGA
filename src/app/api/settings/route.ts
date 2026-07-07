import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { aiStatus, getSetting, setSetting } from "@/ai/providers";

const EDITABLE_KEYS = [
  "ai_provider",
  "openai_api_key",
  "openai_model",
  "anthropic_api_key",
  "anthropic_model",
  "sender_name",
] as const;

function mask(value: string | undefined): string {
  if (!value) return "";
  if (value.length <= 8) return "••••";
  return `${value.slice(0, 4)}••••${value.slice(-4)}`;
}

export async function GET() {
  const db = getDb();
  return NextResponse.json({
    ai: aiStatus(db),
    settings: {
      ai_provider: getSetting(db, "ai_provider") ?? "auto",
      openai_api_key: mask(getSetting(db, "openai_api_key")),
      openai_model: getSetting(db, "openai_model") ?? "",
      anthropic_api_key: mask(getSetting(db, "anthropic_api_key")),
      anthropic_model: getSetting(db, "anthropic_model") ?? "",
      sender_name: getSetting(db, "sender_name") ?? "",
    },
    envKeys: {
      openai: Boolean(process.env.OPENAI_API_KEY),
      anthropic: Boolean(process.env.ANTHROPIC_API_KEY),
    },
  });
}

export async function POST(req: Request) {
  const db = getDb();
  const body = (await req.json().catch(() => ({}))) as Record<string, string>;
  for (const key of EDITABLE_KEYS) {
    const value = body[key];
    if (typeof value === "string" && !value.includes("••")) {
      setSetting(db, key, value);
    }
  }
  return NextResponse.json({ ai: aiStatus(db) });
}
