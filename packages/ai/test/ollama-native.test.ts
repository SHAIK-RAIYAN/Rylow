import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CredentialManager } from "../src/auth/credentials.js";
import { MockKeyringAdapter } from "../src/auth/keyring.js";
import { createAutoModelClient } from "../src/client.js";
import {
  buildOllamaChatRequest,
  DEFAULT_OLLAMA_NUM_CTX,
  parseOllamaChatStream,
} from "../src/codecs/ollama-native.js";
import { resolveOllamaBaseUrl } from "../src/providers/ollama.js";
import { ProviderRegistry } from "../src/registry.js";
import type { NormalizedRequest, StreamEvent } from "../src/types.js";

function req(model: string, extra: Partial<NormalizedRequest> = {}): NormalizedRequest {
  return {
    model: {
      id: model,
      name: model,
      provider: "ollama",
      family: "openai-chat",
      contextWindow: 32768,
      maxOutput: 4096,
      caps: { tools: true, parallelTools: false, reasoning: false },
    },
    system: [{ type: "text", text: "You are Rylow." }],
    messages: [{ id: "u1", role: "user", content: [{ type: "text", text: "list files" }] }],
    tools: [
      {
        name: "list_dir",
        description: "List a directory",
        inputSchema: { type: "object", properties: { path: { type: "string" } } },
      },
    ],
    toolChoice: "auto",
    maxOutputTokens: 1024,
    metadata: { sessionId: "s", agentId: "main", role: "main" },
    ...extra,
  };
}

async function collect(it: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const ev of it) out.push(ev);
  return out;
}

function ndjson(...lines: unknown[]): AsyncIterable<string> {
  const text = `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`;
  return (async function* () {
    // Split mid-line to exercise buffering.
    yield text.slice(0, 7);
    yield text.slice(7);
  })();
}

function isolatedRegistry(): ProviderRegistry {
  return new ProviderRegistry({
    credentialManager: new CredentialManager({
      keyring: Object.assign(new MockKeyringAdapter(), { isMockAvailable: false }),
      credentialsPath: path.join(os.tmpdir(), `rylow-none-${Date.now()}.json`),
    }),
  });
}

describe("Ollama native /api/chat (P06-T11)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("sends num_ctx (default 32768), tools, object tool args and tool_name", () => {
    const body = buildOllamaChatRequest(
      req("qwen2.5-coder:7b", {
        messages: [
          { id: "u1", role: "user", content: [{ type: "text", text: "list" }] },
          {
            id: "a1",
            role: "assistant",
            content: [{ type: "tool_call", id: "c1", name: "list_dir", args: { path: "." } }],
          },
          {
            id: "t1",
            role: "tool",
            content: [{ type: "tool_result", toolCallId: "c1", content: "a.txt" }],
          },
        ],
      }),
    );
    expect(body.options.num_ctx).toBe(DEFAULT_OLLAMA_NUM_CTX);
    expect(body.options.num_predict).toBe(1024);
    expect(body.stream).toBe(true);
    expect(body.messages[0]).toEqual({ role: "system", content: "You are Rylow." });
    expect(body.messages[2]?.tool_calls).toEqual([
      { function: { name: "list_dir", arguments: { path: "." } } },
    ]);
    expect(body.messages[3]?.role).toBe("tool");
    expect(body.messages[3]?.tool_name).toBe("list_dir");
    expect(body.messages[3]?.content).toContain("a.txt");
    expect(body.tools?.[0]?.function.name).toBe("list_dir");

    expect(buildOllamaChatRequest(req("m"), 65536).options.num_ctx).toBe(65536);
  });

  it("parses text, tool calls and usage from NDJSON", async () => {
    const events = await collect(
      parseOllamaChatStream(
        ndjson(
          { model: "m", message: { role: "assistant", content: "Look" }, done: false },
          {
            message: {
              role: "assistant",
              content: "",
              tool_calls: [{ function: { name: "list_dir", arguments: { path: "src" } } }],
            },
            done: false,
          },
          { done: true, done_reason: "stop", prompt_eval_count: 120, eval_count: 9 },
        ),
        { model: "m" },
      ),
    );
    expect(events.filter((e) => e.type === "text.delta")).toEqual([
      { type: "text.delta", text: "Look" },
    ]);
    const end = events.find((e) => e.type === "tool_call.end");
    expect(end).toMatchObject({ args: { path: "src" }, valid: true });
    expect(events.find((e) => e.type === "usage")).toEqual({
      type: "usage",
      usage: { inputTokens: 120, outputTokens: 9 },
    });
    const last = events.at(-1);
    expect(last?.type === "end" && last.stopReason).toBe("tool_use");
  });

  it("maps done_reason length to max_tokens; errors and truncation throw", async () => {
    const events = await collect(
      parseOllamaChatStream(
        ndjson({ message: { content: "x" }, done: false }, { done: true, done_reason: "length" }),
        { model: "m" },
      ),
    );
    const last = events.at(-1);
    expect(last?.type === "end" && last.stopReason).toBe("max_tokens");

    const err = await collect(
      parseOllamaChatStream(ndjson({ error: "model crashed" }), { model: "m" }),
    ).catch((e: unknown) => e);
    expect(err).toMatchObject({ class: "provider" });
    expect(JSON.stringify(err)).toContain("model crashed");
    await expect(
      collect(parseOllamaChatStream(ndjson({ message: { content: "x" } }), { model: "m" })),
    ).rejects.toMatchObject({ code: "PROVIDER_STREAM_TRUNCATED" });
  });

  it("client posts to /api/chat and falls back to /v1 when /api/chat is missing", async () => {
    const urls: string[] = [];
    const fetchFn = (async (input: string) => {
      urls.push(String(input));
      if (String(input).endsWith("/api/chat"))
        return new Response("404 page not found", { status: 404 });
      return new Response(
        'data: {"id":"1","choices":[{"delta":{"content":"hi"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    const client = createAutoModelClient({ registry: isolatedRegistry(), fetchFn });
    const events = await collect(client.stream(req("ollama/m")));
    expect(urls).toEqual([
      "http://localhost:11434/api/chat",
      "http://localhost:11434/v1/chat/completions",
    ]);
    expect(events.some((e) => e.type === "text.delta")).toBe(true);
  });

  it("a missing model (404 model not found) is an error, not a fallback", async () => {
    const urls: string[] = [];
    const fetchFn = (async (input: string) => {
      urls.push(String(input));
      return new Response('{"error":"model \\"nope\\" not found, try pulling it first"}', {
        status: 404,
      });
    }) as unknown as typeof fetch;
    const client = createAutoModelClient({ registry: isolatedRegistry(), fetchFn });
    await expect(collect(client.stream(req("ollama/nope")))).rejects.toThrow();
    expect(urls).toEqual(["http://localhost:11434/api/chat"]);
  });

  it("honours OLLAMA_HOST", () => {
    expect(resolveOllamaBaseUrl({})).toBe("http://localhost:11434/v1");
    expect(resolveOllamaBaseUrl({ OLLAMA_HOST: "0.0.0.0:11434" })).toBe(
      "http://localhost:11434/v1",
    );
    expect(resolveOllamaBaseUrl({ OLLAMA_HOST: "gpu-box" })).toBe("http://gpu-box:11434/v1");
    expect(resolveOllamaBaseUrl({ OLLAMA_HOST: "http://10.0.0.5:8080" })).toBe(
      "http://10.0.0.5:8080/v1",
    );
    expect(resolveOllamaBaseUrl({ OLLAMA_HOST: "https://ollama.com" })).toBe(
      "https://ollama.com/v1",
    );
  });

  it("sends OLLAMA_API_KEY / VLLM_API_KEY as Bearer to local-style providers", async () => {
    vi.stubEnv("OLLAMA_API_KEY", "ollama-cloud-key");
    vi.stubEnv("VLLM_API_KEY", "vllm-key");
    const registry = isolatedRegistry();
    expect((await registry.resolveProviderAsync("ollama"))?.headers.Authorization).toBe(
      "Bearer ollama-cloud-key",
    );
    expect((await registry.resolveProviderAsync("vllm"))?.headers.Authorization).toBe(
      "Bearer vllm-key",
    );
    vi.stubEnv("VLLM_API_KEY", "");
    expect((await registry.resolveProviderAsync("vllm"))?.headers.Authorization).toBeUndefined();
  });

  it("vllm/default resolves to the first model the server lists", async () => {
    const bodies: Array<{ url: string; model?: string }> = [];
    const fetchFn = (async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/models")) {
        return new Response(JSON.stringify({ data: [{ id: "Qwen/Qwen3-8B" }] }));
      }
      bodies.push({ url, model: JSON.parse(String(init?.body)).model });
      return new Response(
        'data: {"id":"1","choices":[{"delta":{"content":"hi"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      );
    }) as unknown as typeof fetch;
    const client = createAutoModelClient({ registry: isolatedRegistry(), fetchFn });
    await collect(client.stream(req("vllm/default")));
    expect(bodies[0]).toEqual({
      url: "http://localhost:8000/v1/chat/completions",
      model: "Qwen/Qwen3-8B",
    });
  });
});
