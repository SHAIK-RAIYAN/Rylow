import { describe, expect, it } from "vitest";
import { buildOllamaChatRequest, parseOllamaChatStream } from "../src/codecs/ollama-native.js";
import {
  DEFAULT_LOCAL_CONNECT_TIMEOUT_MS,
  DEFAULT_LOCAL_FIRST_CHUNK_TIMEOUT_MS,
  RequestGuard,
} from "../src/http-guard.js";
import { fetchOllamaModels } from "../src/providers/ollama.js";
import { SSEParser } from "../src/sse.js";
import type { ModelInfo, NormalizedRequest } from "../src/types.js";

const model = (reasoning: boolean): ModelInfo => ({
  id: "qwen3:8b",
  name: "qwen3:8b",
  provider: "ollama",
  family: "openai-chat",
  contextWindow: 32768,
  maxOutput: 4096,
  caps: { tools: true, parallelTools: false, reasoning },
});
const req = (m: ModelInfo, effort?: NormalizedRequest["effort"]): NormalizedRequest =>
  ({
    model: m,
    system: [],
    messages: [{ id: "u", role: "user", content: [{ type: "text", text: "hi" }] }],
    tools: [],
    toolChoice: "none",
    maxOutputTokens: 100,
    effort,
    metadata: { sessionId: "s", agentId: "main", role: "main" },
  }) as NormalizedRequest;

describe("ollama think", () => {
  it("maps /effort to think for thinking models only", () => {
    expect(buildOllamaChatRequest(req(model(true), "low"), 32768).think).toBe("low");
    expect(buildOllamaChatRequest(req(model(true), "max"), 32768).think).toBe("high");
    expect(buildOllamaChatRequest(req(model(true)), 32768).think).toBeUndefined();
    expect(buildOllamaChatRequest(req(model(false), "high"), 32768).think).toBeUndefined();
  });
});

describe("ollama in-stream errors", () => {
  const run = async (line: string) => {
    async function* body() {
      yield `${line}\n`;
    }
    for await (const _ of parseOllamaChatStream(body(), { model: "m" })) {
      // drain
    }
  };

  it("a missing model or unsupported feature is not retried", async () => {
    await expect(run('{"error":"model \\"x\\" not found"}')).rejects.toMatchObject({
      code: "PROVIDER_MODEL_NOT_FOUND",
      retryable: false,
    });
    await expect(run('{"error":"model requires more system memory"}')).rejects.toMatchObject({
      retryable: false,
    });
    await expect(run('{"error":"something odd"}')).rejects.toMatchObject({ retryable: true });
  });
});

describe("ollama model listing", () => {
  it("sends the auth headers it is given", async () => {
    let seen: Headers | undefined;
    const fetchFn: typeof fetch = async (_url, init) => {
      seen = new Headers(init?.headers);
      return new Response(JSON.stringify({ models: [{ name: "gpt-oss:20b" }] }), { status: 200 });
    };
    const models = await fetchOllamaModels("https://ollama.com", fetchFn, {
      Authorization: "Bearer k",
    });
    expect(seen?.get("authorization")).toBe("Bearer k");
    expect(models[0]?.caps.tools).toBe(true);
    expect(models[0]?.contextWindow).toBe(32768);
  });
});

describe("local timeouts", () => {
  it("allow a long prefill before the first byte", () => {
    const hosted = new RequestGuard({ provider: "p" }) as unknown as Record<string, number>;
    const local = new RequestGuard({ provider: "p", isLocal: true }) as unknown as Record<
      string,
      number
    >;
    expect(local.connectMs).toBe(DEFAULT_LOCAL_CONNECT_TIMEOUT_MS);
    expect(local.firstChunkMs).toBe(DEFAULT_LOCAL_FIRST_CHUNK_TIMEOUT_MS);
    expect(local.connectMs).toBeGreaterThan(hosted.connectMs ?? 0);
  });
});

describe("SSE parser", () => {
  it("handles a huge single data line fed in small chunks quickly and exactly", () => {
    const payload = "x".repeat(400_000);
    const parser = new SSEParser();
    const text = `data: ${payload}\n\n`;
    const out = [];
    const t0 = performance.now();
    for (let i = 0; i < text.length; i += 512) out.push(...parser.feed(text.slice(i, i + 512)));
    const ms = performance.now() - t0;
    expect(out).toHaveLength(1);
    expect(out[0]?.data).toBe(payload);
    expect(ms).toBeLessThan(2_000);
  });

  it("still joins a CRLF split across chunks", () => {
    const parser = new SSEParser();
    const out = [...parser.feed("data: a\r"), ...parser.feed("\n\r\n")];
    expect(out.map((m) => m.data)).toEqual(["a"]);
  });
});
