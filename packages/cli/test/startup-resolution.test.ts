import { LocalDetector, ModelCatalog, ProviderRegistry } from "@rylow/ai";
import type { Settings } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import { resolveStartup } from "../src/runtime/bootstrap.js";

const noKeys = new ProviderRegistry({
  credentialManager: {
    resolve: async () => null,
    resolveSync: () => null,
    getStatus: async () => [],
  } as never,
});

function make(fetchFn: typeof fetch, saved = "") {
  const registry = noKeys;
  const catalog = new ModelCatalog({ registry, loadCache: false });
  const origins = new Map(saved ? [["model.main", { scope: "user" }]] : []) as never;
  return {
    flags: {},
    env: {},
    settings: { model: { main: saved } } as unknown as Settings,
    origins,
    registry,
    catalog,
    detector: new LocalDetector({ fetchFn }),
  };
}

const ollamaFetch = (async (input: string | URL | Request) => {
  const url = String(input);
  if (url.includes(":11434/api/tags")) {
    return new Response(JSON.stringify({ models: [{ name: "qwen3-coder:30b" }] }));
  }
  if (url.includes(":11434/api/show")) {
    return new Response(JSON.stringify({ capabilities: ["completion", "tools"] }));
  }
  throw new TypeError("refused");
}) as typeof fetch;

describe("startup model resolution (UX2-P02)", () => {
  it("uses a running local tool model and says so in one line", async () => {
    const r = await resolveStartup(make(ollamaFetch));
    expect(r.model).toBe("ollama/qwen3-coder:30b");
    expect(r.note).toBe(
      "Using ollama/qwen3-coder:30b (a local model is running). /model to change.",
    );
  });

  it("takes the first local model only if it is not an embedding model", async () => {
    const fetchFn = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes(":11434/api/tags")) {
        return new Response(
          JSON.stringify({ models: [{ name: "nomic-embed-text" }, { name: "llama3.2:3b" }] }),
        );
      }
      if (url.includes(":11434/api/show")) {
        return new Response(JSON.stringify({ capabilities: ["completion", "tools"] }));
      }
      throw new TypeError("refused");
    }) as typeof fetch;
    const r = await resolveStartup(make(fetchFn));
    expect(r.model).toBe("ollama/llama3.2:3b");
  });

  it("does not wait for local servers when the saved model can run", async () => {
    let calls = 0;
    const fetchFn = (async () => {
      calls++;
      throw new TypeError("refused");
    }) as typeof fetch;
    const input = make(fetchFn, "ollama/qwen3:8b");
    const r = await resolveStartup(input);
    expect(r).toEqual({ model: "ollama/qwen3:8b" });
    // The probe is started in the background; startup returned without awaiting it.
    await input.detector.refresh();
    expect(calls).toBeGreaterThan(0);
  });

  it("returns an empty model when nothing is ready", async () => {
    const r = await resolveStartup(
      make((async () => {
        throw new TypeError("refused");
      }) as typeof fetch),
    );
    expect(r.model).toBe("");
  });

  it("an explicit flag wins without probing", async () => {
    let calls = 0;
    const input = make((async () => {
      calls++;
      throw new TypeError("x");
    }) as typeof fetch);
    const r = await resolveStartup({ ...input, flags: { model: "openai/x" } });
    expect(r.model).toBe("openai/x");
    expect(calls).toBe(0);
  });
});
