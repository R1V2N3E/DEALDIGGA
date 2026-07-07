import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { logAudit } from "@/db/audit";
import { aiStatus, getSetting, setSetting } from "@/ai/providers";
import { requireSameOrigin } from "@/lib/security";
import { isValidAutoScanInterval, isValidScanConfigValue } from "@/lib/scan-config";
import { loadAutoScan, loadScanConfig } from "@/db/scan-config";

const EDITABLE_KEYS = [
  "ai_provider",
  "openai_api_key",
  "openai_model",
  "anthropic_api_key",
  "anthropic_model",
  "sender_name",
  // Security charter §6.3: opt-in gate for sending confidential-class data
  // (thesis parameters) to external LLM providers. Default off.
  "ai_send_confidential",
  // UX charter §4.1: appearance theme, "dark" (default) or "light".
  "theme",
  // P1-07 scan operations: scope/caps JSON + auto-scan scheduler switches.
  "scan_config",
  "auto_scan_enabled",
  "auto_scan_interval_hours",
] as const;

/** Boundary validation for enumerated settings; free-form keys pass through. */
function acceptValue(key: (typeof EDITABLE_KEYS)[number], value: string): boolean {
  if (key === "theme") return value === "dark" || value === "light";
  if (key === "scan_config") return isValidScanConfigValue(value);
  if (key === "auto_scan_enabled") return value === "true" || value === "false";
  if (key === "auto_scan_interval_hours") return isValidAutoScanInterval(value);
  return true;
}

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
      // Env keys win over DB keys (charter §2.3); show the masked winner so
      // the UI reflects the key actually in use. Masked values never
      // round-trip on write (the "••" guard below).
      openai_api_key: mask(process.env.OPENAI_API_KEY || getSetting(db, "openai_api_key")),
      openai_model: getSetting(db, "openai_model") ?? "",
      anthropic_api_key: mask(process.env.ANTHROPIC_API_KEY || getSetting(db, "anthropic_api_key")),
      anthropic_model: getSetting(db, "anthropic_model") ?? "",
      sender_name: getSetting(db, "sender_name") ?? "",
      ai_send_confidential: getSetting(db, "ai_send_confidential") ?? "false",
      theme: getSetting(db, "theme") ?? "dark",
      // Effective (parsed + clamped) values so the UI shows what actually runs.
      scan_config: JSON.stringify(loadScanConfig(db)),
      auto_scan_enabled: String(loadAutoScan(db).enabled),
      auto_scan_interval_hours: String(loadAutoScan(db).intervalHours),
    },
    envKeys: {
      openai: Boolean(process.env.OPENAI_API_KEY),
      anthropic: Boolean(process.env.ANTHROPIC_API_KEY),
    },
  });
}

export async function POST(req: Request) {
  const forbidden = requireSameOrigin(req);
  if (forbidden) return forbidden;
  const db = getDb();
  const body = (await req.json().catch(() => ({}))) as Record<string, string>;
  const changed: string[] = [];
  for (const key of EDITABLE_KEYS) {
    const value = body[key];
    if (
      typeof value === "string" &&
      !value.includes("••") &&
      acceptValue(key, value) &&
      value !== (getSetting(db, key) ?? "")
    ) {
      setSetting(db, key, value);
      changed.push(key);
    }
  }
  if (changed.length > 0) {
    // Audit: key names only — never values (charter §7.1).
    logAudit(db, "settings_change", changed.join(","), {
      keys: changed,
      egressToggle: changed.includes("ai_send_confidential")
        ? getSetting(db, "ai_send_confidential")
        : undefined,
    });
  }
  return NextResponse.json({ ai: aiStatus(db) });
}
