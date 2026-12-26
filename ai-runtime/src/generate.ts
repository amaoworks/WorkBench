import { models, resolve } from "./providers.js";
import { type Request, answer, usage } from "./protocol.js";

export async function generate(r: Request, signal: AbortSignal) {
  const { model, options, knownPricing } = resolve(r, signal);
  const m = await models.completeSimple(
    model,
    {
      systemPrompt: r.messages.find((m) => m.role === "system")?.content,
      messages: [
        {
          role: "user",
          content: r.messages.at(-1)!.content,
          timestamp: Date.now(),
        },
      ],
    },
    options,
  );
  usage(r.id, m, knownPricing);
  return answer(m);
}
