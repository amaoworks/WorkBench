import type { Tool, AssistantMessage } from "@earendil-works/pi-ai";

export interface Request {
  id: string;
  op: "models" | "test" | "text" | "chat" | "ping";
  api:
    | "openai-responses"
    | "openai-completions"
    | "anthropic-messages"
    | "google-generative-ai";
  model: string;
  apiKey: string;
  baseUrl: string;
  messages: { role: string; content: string }[];
  tools?: Tool[];
}

export function send(id: string, type: string, data: object = {}) {
  process.stdout.write(JSON.stringify({ id, type, ...data }) + "\n");
}

export function usage(id: string, m: AssistantMessage, priced: boolean) {
  const u = m.usage;
  send(id, "usage", {
    usage: {
      inputTokens: u.input,
      outputTokens: u.output,
      cacheReadTokens: u.cacheRead,
      cacheWriteTokens: u.cacheWrite,
      cost: priced ? u.cost.total : undefined,
    },
    failed: ["error", "aborted"].includes(m.stopReason),
  });
}

export function answer(m: AssistantMessage) {
  if (["error", "aborted", "toolUse"].includes(m.stopReason))
    throw Error("generation failed");
  return {
    text: m.content.map((c) => (c.type === "text" ? c.text : "")).join(""),
    responseId: m.responseId,
  };
}
