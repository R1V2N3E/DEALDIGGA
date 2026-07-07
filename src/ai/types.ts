/** Provider-neutral AI contract. Nothing outside src/ai imports provider SDKs. */

export type AiProviderId = "openai" | "anthropic" | "fallback";

export interface AiCompletionRequest {
  system?: string;
  user: string;
  /** Ask the model to return strict JSON. */
  json?: boolean;
  maxTokens?: number;
}

// ---------------------------------------------------------------------------
// Multi-turn tool calling (R-08, additive). `complete()` stays untouched;
// clients that support native tool use additionally expose completeWithTools.
// ---------------------------------------------------------------------------

/** One tool the model may call. `parameters` is a JSON-Schema object. */
export interface AiToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

/** A tool invocation requested by the model. */
export interface AiToolCall {
  /** Provider-issued call id, echoed back on the tool-result message. */
  id: string;
  name: string;
  /** Parsed arguments; {} when the model emitted unparseable JSON. */
  arguments: Record<string, unknown>;
}

/** Provider-neutral chat message for the tool loop. */
export type AiToolMessage =
  | { role: "user"; content: string }
  | { role: "assistant"; content?: string; toolCalls?: AiToolCall[] }
  | { role: "tool"; toolCallId: string; name: string; content: string };

export interface AiToolCompletionRequest {
  system?: string;
  messages: AiToolMessage[];
  tools: AiToolSpec[];
  maxTokens?: number;
}

export interface AiToolCompletionResult {
  /** Assistant text, if any (may accompany tool calls). */
  text: string | null;
  toolCalls: AiToolCall[];
  stopReason: "tool_calls" | "end";
}

export interface AiClient {
  id: AiProviderId;
  /** Human-readable label incl. model, e.g. "OpenAI · gpt-4o-mini". */
  label: string;
  /** True when a real LLM backs this client. */
  live: boolean;
  complete(req: AiCompletionRequest): Promise<string>;
  /**
   * Multi-turn tool calling (R-08). Optional and additive: absent on the
   * deterministic fallback client — callers must branch, exactly like they
   * branch on `live` before `complete()`.
   */
  completeWithTools?(req: AiToolCompletionRequest): Promise<AiToolCompletionResult>;
}

export interface AiStatus {
  provider: AiProviderId;
  label: string;
  live: boolean;
  detail: string;
}
