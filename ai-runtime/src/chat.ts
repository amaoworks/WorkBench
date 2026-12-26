import { runAgentLoop, type AgentTool } from "@earendil-works/pi-agent-core";
import { createInitialSystemMessage } from "@earendil-works/pi-ai/utils/transcript";
import {
  estimateContextTokens,
  estimateMessageTokens,
} from "@earendil-works/pi-ai/utils/estimate";
import type { Message, AssistantMessage } from "@earendil-works/pi-ai";
import { models, resolve } from "./providers.js";
import { type Request, send, usage, answer } from "./protocol.js";

function prune(messages: Message[], budget: number) {
  const kept = messages.slice();
  const start = kept[0]?.role === "system" ? 1 : 0;
  let size = estimateContextTokens(kept).tokens;
  while (size > budget) {
    const next = kept.findIndex((m, i) => i > start && m.role === "user");
    if (next < 0) break;
    for (const m of kept.splice(start, next - start))
      size -= estimateMessageTokens(m);
  }
  return kept;
}

export async function chat(
  r: Request,
  signal: AbortSignal,
  call: (id: string, name: string, args: unknown) => Promise<string>,
) {
  const { model, options, knownPricing } = resolve(r, signal);
  let original: unknown;
  let round = 0,
    calls = 0;
  const tools: AgentTool[] = (r.tools ?? []).map((t) => ({
    ...t,
    label: t.name,
    async execute(id) {
      return {
        content: [{ type: "text", text: await call(id, t.name, original) }],
        details: null,
      };
    },
  }));
  const system = r.messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n");
  const initial = createInitialSystemMessage(system, tools);
  const history: Message[] = initial ? [initial] : [];
  for (const { role, content } of r.messages) {
    const timestamp = Date.now();
    if (role === "user") history.push({ role, content, timestamp });
    if (role === "assistant")
      history.push({
        role,
        timestamp,
        api: r.api,
        provider: model.provider,
        model: model.id,
        content: [{ type: "text", text: content }],
        stopReason: "stop",
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      });
  }
  const prompt = history.pop();
  if (prompt?.role !== "user") throw Error("missing prompt");
  const budget =
    model.contextWindow - 2048 - Math.max(4096, model.contextWindow * 0.15);
  let last: AssistantMessage | undefined;
  await runAgentLoop(
    [prompt],
    { messages: history, tools },
    {
      ...options,
      model,
      toolExecution: "sequential",
      convertToLlm: (m) => m,
      transformContext: async (m) => prune(m, budget),
      prepareRequest({ context }) {
        if (++round === 5 || calls === 16) {
          const bare = createInitialSystemMessage(system, []);
          const messages = context.messages.filter((m) => m.role !== "system");
          return {
            context: {
              messages: bare ? [bare, ...messages] : messages,
              tools: [],
            },
          };
        }
      },
      finishTurn() {
        if (round >= 5) return { action: "end" };
      },
      async beforeToolCall({ toolCall }) {
        // Pi passes coerced args to execute. Go validates the original JSON.
        original = toolCall.arguments;
        return undefined;
      },
    },
    (event) => {
      if (
        event.type === "message_update" &&
        event.assistantMessageEvent.type === "text_delta"
      )
        send(r.id, "delta", { text: event.assistantMessageEvent.delta });
      if (event.type === "message_end" && event.message.role === "assistant") {
        last = event.message;
        usage(r.id, last, knownPricing);
        const count = last.content.filter((c) => c.type === "toolCall").length;
        calls += count;
        if (calls > 16 || (round >= 5 && count)) throw Error("tool limit");
      }
    },
    signal,
    models.streamSimple.bind(models),
  );
  if (!last) throw Error("no reply");
  return answer(last);
}
