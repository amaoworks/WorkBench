import { createInterface } from "node:readline";
import { type Request, send } from "./protocol.js";
import { list } from "./providers.js";
import { generate } from "./generate.js";
import { chat } from "./chat.js";

interface Active {
  controller: AbortController;
  tool?: { id: string; resolve: (s: string) => void };
}
const active = new Map<string, Active>();
async function run(r: Request) {
  const state: Active = { controller: new AbortController() };
  active.set(r.id, state);
  const { signal } = state.controller;
  try {
    let result;
    switch (r.op) {
      case "ping":
        result = {};
        break;
      case "models":
        result = await list(r, signal);
        break;
      case "test":
      case "text":
        result = await generate(r, signal);
        break;
      case "chat":
        result = await chat(
          r,
          signal,
          (callId, name, args) =>
            new Promise((resolve, reject) => {
              signal.throwIfAborted();
              const abort = () => reject(Error("aborted"));
              signal.addEventListener("abort", abort, { once: true });
              state.tool = {
                id: callId,
                resolve: (s) => {
                  signal.removeEventListener("abort", abort);
                  resolve(s);
                },
              };
              send(r.id, "tool.call", { callId, name, arguments: args });
            }),
        );
        break;
      default:
        throw Error("unknown operation");
    }
    send(r.id, "done", result);
  } catch {
    send(r.id, "error");
  } finally {
    active.delete(r.id);
  }
}

const input = createInterface({ input: process.stdin });
input.on("line", (line) => {
  const r = JSON.parse(line);
  const state = active.get(r.id);
  switch (r.op) {
    case "shutdown":
      input.close();
      break;
    case "abort":
      state?.controller.abort();
      break;
    case "tool.result":
      if (state?.tool && state.tool.id === r.callId) {
        state.tool.resolve(r.text);
        state.tool = undefined;
      }
      break;
    default:
      void run(r);
  }
});
input.on("close", () => {
  for (const a of active.values()) a.controller.abort();
  process.stdin.destroy();
});
