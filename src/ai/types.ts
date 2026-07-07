/** Provider-neutral AI contract. Nothing outside src/ai imports provider SDKs. */

export type AiProviderId = "openai" | "anthropic" | "fallback";

export interface AiCompletionRequest {
  system?: string;
  user: string;
  /** Ask the model to return strict JSON. */
  json?: boolean;
  maxTokens?: number;
}

export interface AiClient {
  id: AiProviderId;
  /** Human-readable label incl. model, e.g. "OpenAI · gpt-4o-mini". */
  label: string;
  /** True when a real LLM backs this client. */
  live: boolean;
  complete(req: AiCompletionRequest): Promise<string>;
}

export interface AiStatus {
  provider: AiProviderId;
  label: string;
  live: boolean;
  detail: string;
}
