import { runAgent, type AgentRunFinal, type AgentRunRequest } from "@/ai/agent";
import type { DB } from "@/db";
import type { AiClient } from "@/ai/types";
import { encodeAssistantEvent } from "@/lib/assistant";

/**
 * AgentEvent generator → ndjson byte stream (R-09). Lives beside the route
 * so tests can drive it with an in-memory db and a scripted AiClient (the
 * same injection point the agent runtime's own tests use) without standing
 * up a server. The route hands this to `new Response(...)` directly.
 *
 * Abort contract: when the client disconnects, the runtime cancels the
 * stream; `cancel` closes the generator, which stops the agent loop at its
 * current yield point. The persisted run then honestly stays "running"
 * (interrupted) in history rather than pretending it finished.
 */
export function agentEventStream(
  db: DB,
  req: AgentRunRequest,
  deps: { client?: AiClient } = {},
): ReadableStream<Uint8Array> {
  const gen = runAgent(db, req, deps);
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for (let next = await gen.next(); !next.done; next = await gen.next()) {
          controller.enqueue(encoder.encode(encodeAssistantEvent(next.value)));
        }
      } catch {
        // Client gone mid-write or generator failure after its own error
        // event — nothing left to tell the consumer.
      }
      try {
        controller.close();
      } catch {
        // Already cancelled by the consumer.
      }
    },
    cancel() {
      void gen.return(undefined as unknown as AgentRunFinal);
    },
  });
}
