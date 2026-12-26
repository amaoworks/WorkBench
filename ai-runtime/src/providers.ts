import {
  createModels,
  createProvider,
  type Models,
} from "@earendil-works/pi-ai/models";
import { envApiKeyAuth, type Model, type Api } from "@earendil-works/pi-ai";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { googleGenerativeAIApi } from "@earendil-works/pi-ai/api/google-generative-ai.lazy";
import { OPENAI_MODELS } from "@earendil-works/pi-ai/providers/openai.models";
import { ANTHROPIC_MODELS } from "@earendil-works/pi-ai/providers/anthropic.models";
import { GOOGLE_MODELS } from "@earendil-works/pi-ai/providers/google.models";
import type { Request } from "./protocol.js";

function catalog(): Models {
  const m = createModels();
  const auth = { apiKey: envApiKeyAuth("API Key", []) };
  m.setProvider(
    createProvider<Api>({
      id: "openai",
      auth,
      models: Object.values(OPENAI_MODELS),
      api: {
        "openai-responses": openAIResponsesApi(),
        "openai-completions": openAICompletionsApi(),
      },
    }),
  );
  m.setProvider(
    createProvider({
      id: "anthropic",
      auth,
      models: Object.values(ANTHROPIC_MODELS),
      api: anthropicMessagesApi(),
    }),
  );
  m.setProvider(
    createProvider({
      id: "google",
      auth,
      models: Object.values(GOOGLE_MODELS),
      api: googleGenerativeAIApi(),
    }),
  );
  return m;
}
export const models = catalog();

function guarded(base: string): typeof fetch {
  const origin = new URL(base).origin;
  return (input, init) => {
    const url = new URL(
      input instanceof globalThis.Request ? input.url : input,
    );
    if (!["https:", "http:"].includes(url.protocol) || url.origin !== origin)
      throw Error("invalid destination");
    return fetch(input, { ...init, redirect: "error" });
  };
}

export function resolve(r: Request, signal: AbortSignal) {
  const provider = r.api.split("-")[0];
  const known = models.getModel(provider, r.model);
  const model: Model<Api> = {
    ...(known ?? {
      name: r.model,
      reasoning: false,
      input: ["text"],
      contextWindow: 32768,
      maxTokens: 2048,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    }),
    id: r.model,
    provider,
    api: r.api,
    baseUrl: r.baseUrl,
  };
  return {
    model: Object.freeze(model),
    knownPricing: !!known,
    options: {
      signal,
      apiKey: r.apiKey,
      maxTokens: 2048,
      maxRetries: 0,
      fetch: guarded(r.baseUrl),
    },
  };
}

export async function list(r: Request, signal: AbortSignal) {
  const google = r.api === "google-generative-ai",
    anthropic = r.api === "anthropic-messages";
  const url = new URL(r.baseUrl + (anthropic ? "/v1/models" : "/models"));
  const headers = new Headers();
  if (google) headers.set("x-goog-api-key", r.apiKey);
  else if (anthropic) {
    headers.set("x-api-key", r.apiKey);
    headers.set("anthropic-version", "2023-06-01");
  } else headers.set("Authorization", "Bearer " + r.apiKey);
  let remaining = 2 * 1024 * 1024;
  const ids = new Set<string>();
  for (let page = 0; page < 20; page++) {
    const response = await guarded(r.baseUrl)(url, { headers, signal });
    if (!response.ok || !response.body) throw Error("listing failed");
    const chunks: Uint8Array[] = [];
    for await (const chunk of response.body) {
      remaining -= chunk.length;
      if (remaining < 0) throw Error("listing too large");
      chunks.push(chunk);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const data = google ? body.models : body.data;
    if (!Array.isArray(data)) throw Error("invalid listing");
    for (const item of data) {
      if (
        google &&
        !item.supportedGenerationMethods?.includes("generateContent")
      )
        continue;
      const raw = google ? item.name : item.id;
      if (typeof raw !== "string") continue;
      const id = (google ? raw.replace(/^models\//, "") : raw).trim();
      if (id && Buffer.byteLength(id) <= 200 && !/\p{Cc}/u.test(id))
        ids.add(id);
    }
    const next = google
      ? body.nextPageToken
      : body.has_more && (body.last_id ?? data.at(-1)?.id);
    if (!next) return { models: [...ids].sort() };
    url.searchParams.set(google ? "pageToken" : anthropic ? "after_id" : "after", next);
  }
  throw Error("too many pages");
}
