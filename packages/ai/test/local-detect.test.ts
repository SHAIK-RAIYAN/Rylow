import { describe, expect, it } from "vitest";
import {
  LocalDetector,
  looksLikeEmbeddingModel,
  pickBestLocalModel,
  probeLocalServers,
} from "../src/local-detect.js";

function routeFetch(routes: Record<string, unknown>, calls: string[] = []): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    const key = Object.keys(routes).find((k) => url.includes(k));
    if (!key) throw new TypeError("fetch failed: ECONNREFUSED");
    return new Response(JSON.stringify(routes[key]), { status: 200 });
  }) as typeof fetch;
}

describe("local server detection (UX2-P01)", () => {
  it("finds nothing when no port answers (and never throws)", async () => {
    expect(await probeLocalServers({ fetchFn: routeFetch({}) })).toEqual([]);
  });

  it("reads Ollama models, capabilities, context and loaded state", async () => {
    const calls: string[] = [];
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push(url);
      if (url.includes(":11434/api/show")) {
        const name = JSON.parse(String(init?.body)).model as string;
        const caps = name.includes("embed")
          ? ["embedding"]
          : name === "llama3.2:1b"
            ? ["completion"]
            : ["completion", "tools"];
        return new Response(
          JSON.stringify({
            capabilities: caps,
            model_info: { "general.architecture": "qwen3", "qwen3.context_length": 262144 },
          }),
        );
      }
      if (url.includes(":11434/api/tags")) {
        return new Response(
          JSON.stringify({
            models: [
              { name: "nomic-embed-text:latest", details: { family: "nomic-bert" } },
              { name: "llama3.2:1b" },
              { name: "qwen3-coder:30b" },
            ],
          }),
        );
      }
      if (url.includes(":11434/api/ps")) {
        return new Response(JSON.stringify({ models: [{ name: "qwen3-coder:30b" }] }));
      }
      throw new TypeError("ECONNREFUSED");
    }) as typeof fetch;
    const servers = await probeLocalServers({ fetchFn });
    expect(servers).toHaveLength(1);
    const [ollama] = servers;
    expect(ollama?.providerId).toBe("ollama");
    const byId = Object.fromEntries((ollama?.models ?? []).map((m) => [m.id, m]));
    expect(byId["nomic-embed-text:latest"]?.embedding).toBe(true);
    expect(byId["llama3.2:1b"]).toMatchObject({ tools: false, embedding: false });
    expect(byId["qwen3-coder:30b"]).toMatchObject({
      tools: true,
      contextWindow: 262144,
      loaded: true,
      ref: "ollama/qwen3-coder:30b",
    });
    // Localhost only.
    for (const url of calls) expect(new URL(url).hostname).toBe("localhost");
  });

  it("honours OLLAMA_HOST", async () => {
    const calls: string[] = [];
    await probeLocalServers({
      fetchFn: routeFetch({}, calls),
      env: { OLLAMA_HOST: "127.0.0.1:9999" },
    });
    expect(calls.some((u) => u.startsWith("http://127.0.0.1:9999/api/tags"))).toBe(true);
    expect(calls.some((u) => u.includes(":11434"))).toBe(false);
  });

  it("reads LM Studio tool capability and type from /api/v0/models", async () => {
    const servers = await probeLocalServers({
      fetchFn: routeFetch({
        "localhost:1234/api/v0/models": {
          data: [
            {
              id: "text-embedding-nomic",
              type: "embeddings",
              state: "not-loaded",
              max_context_length: 2048,
            },
            {
              id: "qwen2.5-coder-7b",
              type: "llm",
              state: "loaded",
              max_context_length: 32768,
              capabilities: ["tool_use"],
            },
            { id: "tiny-chat", type: "llm", state: "not-loaded", capabilities: [] },
          ],
        },
      }),
    });
    const models = servers[0]?.models ?? [];
    expect(servers[0]?.providerId).toBe("lmstudio");
    expect(models.find((m) => m.id === "text-embedding-nomic")?.embedding).toBe(true);
    expect(models.find((m) => m.id === "qwen2.5-coder-7b")).toMatchObject({
      tools: true,
      loaded: true,
      contextWindow: 32768,
    });
    expect(models.find((m) => m.id === "tiny-chat")?.tools).toBe(false);
  });

  it("detects llama.cpp, vLLM and Jan from /v1/models", async () => {
    const servers = await probeLocalServers({
      fetchFn: routeFetch({
        "localhost:8080/v1/models": { data: [{ id: "gguf-model", meta: { n_ctx_train: 8192 } }] },
        "localhost:8000/v1/models": { data: [{ id: "Qwen/Qwen3-8B", max_model_len: 40960 }] },
        "localhost:1337/v1/models": { data: [{ id: "jan-v1" }] },
      }),
    });
    expect(servers.map((s) => s.providerId)).toEqual(["llamacpp", "vllm", "jan"]);
    expect(servers[0]?.models[0]?.contextWindow).toBe(8192);
    expect(servers[1]?.models[0]).toMatchObject({
      ref: "vllm/Qwen/Qwen3-8B",
      contextWindow: 40960,
    });
  });

  it("ignores a port that answers with something that is not a model list", async () => {
    const servers = await probeLocalServers({
      fetchFn: routeFetch({ "localhost:8080/v1/models": { hello: "world" } }),
    });
    expect(servers).toEqual([]);
  });

  it("gives every probe a timeout signal", async () => {
    const signals: Array<AbortSignal | undefined> = [];
    const fetchFn = (async (_u: string | URL | Request, init?: RequestInit) => {
      signals.push(init?.signal ?? undefined);
      throw new TypeError("refused");
    }) as typeof fetch;
    await probeLocalServers({ fetchFn });
    expect(signals.length).toBeGreaterThan(0);
    expect(signals.every((s) => s !== undefined)).toBe(true);
  });

  it("flags embedding ids", () => {
    expect(looksLikeEmbeddingModel("nomic-embed-text")).toBe(true);
    expect(looksLikeEmbeddingModel("bge-m3")).toBe(true);
    expect(looksLikeEmbeddingModel("qwen3-coder:30b")).toBe(false);
  });

  it("picks the best chat model: tools first, never embedding, deterministic", () => {
    const m = (id: string, extra: object = {}) => ({
      id,
      ref: `ollama/${id}`,
      embedding: false,
      ...extra,
    });
    const best = pickBestLocalModel([
      m("embed", { embedding: true, tools: true }),
      m("a-no-tools", { tools: false, contextWindow: 999999 }),
      m("b-unknown", { contextWindow: 4096 }),
      m("c-tools-small", { tools: true, contextWindow: 8192 }),
      m("d-tools-big", { tools: true, contextWindow: 65536 }),
    ]);
    expect(best?.id).toBe("d-tools-big");
    expect(pickBestLocalModel([m("only-embed", { embedding: true })])).toBeUndefined();
  });

  it("detector: start() does not block, caches, and refresh() re-probes", async () => {
    let up = false;
    const calls: string[] = [];
    const fetchFn = (async (input: string | URL | Request) => {
      const url = String(input);
      calls.push(url);
      if (up && url.includes(":1337/v1/models")) {
        return new Response(JSON.stringify({ data: [{ id: "jan-v1" }] }));
      }
      throw new TypeError("refused");
    }) as typeof fetch;
    const d = new LocalDetector({ fetchFn });
    d.start();
    expect(d.probed).toBe(false);
    await d.refresh();
    expect(d.probed).toBe(true);
    expect(d.servers()).toEqual([]);
    const before = calls.length;
    d.start(); // already probed: no new traffic
    expect(calls.length).toBe(before);
    up = true;
    await d.noteRefused();
    expect(d.chatModels().map((x) => x.ref)).toEqual(["jan/jan-v1"]);
    expect(d.find("jan/jan-v1")?.id).toBe("jan-v1");
  });

  it("detector: concurrent refreshes share one probe", async () => {
    let n = 0;
    const fetchFn = (async () => {
      n++;
      throw new TypeError("refused");
    }) as typeof fetch;
    const d = new LocalDetector({ fetchFn });
    await Promise.all([d.refresh(), d.refresh(), d.refresh()]);
    expect(n).toBeLessThanOrEqual(6);
  });

  it("detector: a throwing listener does not reject the probe or starve other listeners", async () => {
    const fetchFn = (async () => {
      throw new TypeError("refused");
    }) as typeof fetch;
    const d = new LocalDetector({ fetchFn });
    const seen: number[] = [];
    d.onChange(() => {
      throw new Error("listener bug");
    });
    d.onChange((servers) => seen.push(servers.length));
    await expect(d.refresh()).resolves.toEqual([]);
    expect(seen).toEqual([0]);
    expect(d.probed).toBe(true);
  });
});
