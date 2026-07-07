import { eq } from "drizzle-orm";
import type { DB } from "@/db";
import { schema } from "@/db";
import type {
  AiClient,
  AiCompletionRequest,
  AiProviderId,
  AiStatus,
  AiToolCall,
  AiToolCompletionRequest,
  AiToolCompletionResult,
  AiToolMessage,
} from "./types";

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
  // DEALDIGGA_* is canonical since the F-10 rename; DEALSCOUT_* kept as fallback for existing env files.
  const pref = (
    getSetting(db, "ai_provider") ??
    process.env.DEALDIGGA_AI_PROVIDER ??
    process.env.DEALSCOUT_AI_PROVIDER ??
    "auto"
  ).toLowerCase();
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

function parseToolArgs(raw: string | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

// ------------------------------------------------------- OpenAI wire shapes

interface OpenAiToolCallWire {
  id: string;
  type: string;
  function: { name: string; arguments: string };
}

type OpenAiMessageWire =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: OpenAiToolCallWire[] }
  | { role: "tool"; tool_call_id: string; content: string };

function toOpenAiMessages(system: string | undefined, messages: AiToolMessage[]): OpenAiMessageWire[] {
  const out: OpenAiMessageWire[] = [];
  if (system) out.push({ role: "system", content: system });
  for (const m of messages) {
    if (m.role === "user") {
      out.push({ role: "user", content: m.content });
    } else if (m.role === "assistant") {
      out.push({
        role: "assistant",
        content: m.content ?? null,
        ...(m.toolCalls && m.toolCalls.length > 0
          ? {
              tool_calls: m.toolCalls.map((tc) => ({
                id: tc.id,
                type: "function",
                function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
              })),
            }
          : {}),
      });
    } else {
      out.push({ role: "tool", tool_call_id: m.toolCallId, content: m.content });
    }
  }
  return out;
}

function openaiClient(cfg: ResolvedConfig): AiClient {
  return {
    id: "openai",
    label: `OpenAI · ${cfg.model}`,
    live: true,
    async completeWithTools(req: AiToolCompletionRequest): Promise<AiToolCompletionResult> {
      const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.apiKey}`,
        },
        body: JSON.stringify({
          model: cfg.model,
          max_tokens: req.maxTokens ?? 2000,
          messages: toOpenAiMessages(req.system, req.messages),
          tools: req.tools.map((t) => ({
            type: "function",
            function: { name: t.name, description: t.description, parameters: t.parameters },
          })),
        }),
      });
      if (!res.ok) {
        throw new Error(`OpenAI HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
      }
      const data = (await res.json()) as {
        choices?: { message?: { content?: string | null; tool_calls?: OpenAiToolCallWire[] } }[];
      };
      const msg = data.choices?.[0]?.message;
      if (!msg) throw new Error("OpenAI returned an empty completion");
      const toolCalls: AiToolCall[] = (msg.tool_calls ?? [])
        .filter((tc) => tc.type === "function")
        .map((tc) => ({ id: tc.id, name: tc.function.name, arguments: parseToolArgs(tc.function.arguments) }));
      return {
        text: msg.content ?? null,
        toolCalls,
        stopReason: toolCalls.length > 0 ? "tool_calls" : "end",
      };
    },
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

// ---------------------------------------------------- Anthropic wire shapes

type AnthropicContentWire =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; tool_use_id: string; content: string };

interface AnthropicMessageWire {
  role: "user" | "assistant";
  content: string | AnthropicContentWire[];
}

/**
 * Anthropic has no dedicated tool role: tool results travel as tool_result
 * blocks inside a user message, and consecutive same-role messages are
 * coalesced.
 */
function toAnthropicMessages(messages: AiToolMessage[]): AnthropicMessageWire[] {
  const out: AnthropicMessageWire[] = [];
  const push = (role: "user" | "assistant", blocks: AnthropicContentWire[]) => {
    const last = out[out.length - 1];
    if (last && last.role === role && Array.isArray(last.content)) {
      last.content.push(...blocks);
    } else {
      out.push({ role, content: blocks });
    }
  };
  for (const m of messages) {
    if (m.role === "user") {
      push("user", [{ type: "text", text: m.content }]);
    } else if (m.role === "assistant") {
      const blocks: AnthropicContentWire[] = [];
      if (m.content) blocks.push({ type: "text", text: m.content });
      for (const tc of m.toolCalls ?? []) {
        blocks.push({ type: "tool_use", id: tc.id, name: tc.name, input: tc.arguments });
      }
      if (blocks.length > 0) push("assistant", blocks);
    } else {
      push("user", [{ type: "tool_result", tool_use_id: m.toolCallId, content: m.content }]);
    }
  }
  return out;
}

function anthropicClient(cfg: ResolvedConfig): AiClient {
  return {
    id: "anthropic",
    label: `Anthropic · ${cfg.model}`,
    live: true,
    async completeWithTools(req: AiToolCompletionRequest): Promise<AiToolCompletionResult> {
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
          messages: toAnthropicMessages(req.messages),
          tools: req.tools.map((t) => ({
            name: t.name,
            description: t.description,
            input_schema: t.parameters,
          })),
        }),
      });
      if (!res.ok) {
        throw new Error(`Anthropic HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
      }
      const data = (await res.json()) as {
        stop_reason?: string;
        content?: { type: string; text?: string; id?: string; name?: string; input?: Record<string, unknown> }[];
      };
      const blocks = data.content ?? [];
      const text = blocks
        .filter((b) => b.type === "text" && b.text)
        .map((b) => b.text as string)
        .join("\n");
      const toolCalls: AiToolCall[] = blocks
        .filter((b) => b.type === "tool_use" && b.id && b.name)
        .map((b) => ({ id: b.id as string, name: b.name as string, arguments: b.input ?? {} }));
      return {
        text: text || null,
        toolCalls,
        stopReason: toolCalls.length > 0 ? "tool_calls" : "end",
      };
    },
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
  // DEALDIGGA_* is canonical since the F-10 rename; DEALSCOUT_* kept as fallback for existing env files.
  const v =
    getSetting(db, "ai_send_confidential") ??
    process.env.DEALDIGGA_AI_SEND_CONFIDENTIAL ??
    process.env.DEALSCOUT_AI_SEND_CONFIDENTIAL;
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
