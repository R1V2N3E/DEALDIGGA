import { eq } from "drizzle-orm";
import type { DB } from "@/db";
import { schema } from "@/db";
import type { AiClient, AiCompletionRequest, AiProviderId, AiStatus } from "./types";

/**
 * Provider resolution. API keys: env vars take precedence over DB settings
 * (security charter §2.3 — "Env-var keys are preferred over DB storage");
 * the settings-KV keys remain the fallback for users without an env file.
 * Non-secret preferences (provider choice, model pins) stay DB-first so the
 * Settings UI keeps working. With no key anywhere we return the fallback
 * client, and every feature still works through its deterministic path.
 */

export function getSetting(db: DB, key: string): string | undefined {
  const row = db.select().from(schema.settings).where(eq(schema.settings.key, key)).get();
  return row?.value || undefined;
}

export function setSetting(db: DB, key: string, value: string): void {
  db.insert(schema.settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: schema.settings.key, set: { value } })
    .run();
}

interface ResolvedConfig {
  provider: AiProviderId;
  apiKey?: string;
  model: string;
  baseUrl: string;
}

function resolveConfig(db: DB): ResolvedConfig {
  const pref = (getSetting(db, "ai_provider") ?? process.env.DEALSCOUT_AI_PROVIDER ?? "auto").toLowerCase();
  const openaiKey = process.env.OPENAI_API_KEY || getSetting(db, "openai_api_key");
  const anthropicKey = process.env.ANTHROPIC_API_KEY || getSetting(db, "anthropic_api_key");
  const openaiModel = getSetting(db, "openai_model") ?? process.env.OPENAI_MODEL ?? "gpt-4o-mini";
  const anthropicModel =
    getSetting(db, "anthropic_model") ?? process.env.ANTHROPIC_MODEL ?? "claude-sonnet-4-5";
  const openaiBase = process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1";

  if ((pref === "openai" || pref === "auto") && openaiKey) {
    return { provider: "openai", apiKey: openaiKey, model: openaiModel, baseUrl: openaiBase };
  }
  if ((pref === "anthropic" || pref === "auto") && anthropicKey) {
    return {
      provider: "anthropic",
      apiKey: anthropicKey,
      model: anthropicModel,
      baseUrl: "https://api.anthropic.com",
    };
  }
  return { provider: "fallback", model: "deterministic", baseUrl: "" };
}

function openaiClient(cfg: ResolvedConfig): AiClient {
  return {
    id: "openai",
    label: `OpenAI · ${cfg.model}`,
    live: true,
    async complete(req: AiCompletionRequest): Promise<string> {
      const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.apiKey}`,
        },
        body: JSON.stringify({
          model: cfg.model,
          max_tokens: req.maxTokens ?? 2000,
          ...(req.json ? { response_format: { type: "json_object" } } : {}),
          messages: [
            ...(req.system ? [{ role: "system", content: req.system }] : []),
            { role: "user", content: req.user },
          ],
        }),
      });
      if (!res.ok) {
        throw new Error(`OpenAI HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
      }
      const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
      const text = data.choices?.[0]?.message?.content;
      if (!text) throw new Error("OpenAI returned an empty completion");
      return text;
    },
  };
}

function anthropicClient(cfg: ResolvedConfig): AiClient {
  return {
    id: "anthropic",
    label: `Anthropic · ${cfg.model}`,
    live: true,
    async complete(req: AiCompletionRequest): Promise<string> {
      const res = await fetch(`${cfg.baseUrl}/v1/messages`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": cfg.apiKey as string,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: cfg.model,
          max_tokens: req.maxTokens ?? 2000,
          system: req.system,
          messages: [
            {
              role: "user",
              content: req.json ? `${req.user}\n\nRespond with a single valid JSON object and nothing else.` : req.user,
            },
          ],
        }),
      });
      if (!res.ok) {
        throw new Error(`Anthropic HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
      }
      const data = (await res.json()) as { content?: { type: string; text?: string }[] };
      const text = data.content?.find((c) => c.type === "text")?.text;
      if (!text) throw new Error("Anthropic returned an empty completion");
      return text;
    },
  };
}

const fallbackClient: AiClient = {
  id: "fallback",
  label: "Deterministic analyst (no API key)",
  live: false,
  async complete(): Promise<string> {
    throw new Error(
      "Fallback provider has no LLM; features must branch on client.live before calling complete()",
    );
  },
};

export function resolveAi(db: DB): AiClient {
  const cfg = resolveConfig(db);
  if (cfg.provider === "openai") return openaiClient(cfg);
  if (cfg.provider === "anthropic") return anthropicClient(cfg);
  return fallbackClient;
}

/**
 * Security charter §6.3 egress gate: confidential-class data (thesis/buy-box
 * parameters, notes, valuations) may reach an external LLM only with this
 * explicit opt-in (settings toggle or env var). Default off. The local
 * deterministic path is unaffected — nothing leaves the machine there.
 */
export function aiMaySendConfidential(db: DB): boolean {
  const v = getSetting(db, "ai_send_confidential") ?? process.env.DEALSCOUT_AI_SEND_CONFIDENTIAL;
  return v === "true" || v === "1";
}

export function aiStatus(db: DB): AiStatus {
  const client = resolveAi(db);
  return {
    provider: client.id,
    label: client.label,
    live: client.live,
    detail: client.live
      ? "Live LLM: dossiers, letters and query parsing use the model."
      : "No API key configured — running on the built-in deterministic analyst. Add a key in Settings or .env.local to upgrade.",
  };
}
