import { describe, expect, it } from "vitest";
import { createHttpModelClient } from "../../src/client.js";
import {
  buildOpenAIChatRequest,
  mapOpenAIEffort,
  parseOpenAIChatError,
  parseOpenAIChatStream,
} from "../../src/codecs/openai-chat.js";
import { streamWithRetryAndFallback } from "../../src/error-taxonomy.js";
import { deepseekProvider } from "../../src/providers/deepseek.js";
import type { ModelInfo, NormalizedRequest, StreamEvent } from "../../src/types.js";

// P06-T08: OpenAI Chat codec — 400 classification and max_tokens repair,
// effort map, tool deltas without index, DeepSeek cache-hit tokens.

async function* chunks(...parts: unknown[]): AsyncIterable<string> {
  for (const p of parts) yield typeof p === "string" ? p : `data: ${JSON.stringify(p)}\n\n`;
}
async function drain(stream: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const e of stream) events.push(e);
  return events;
}

const model: ModelInfo = {
  id: "gpt-x",
  name: "GPT X",
  provider: "openai",
  family: "openai-chat",
  contextWindow: 128_000,
  maxOutput: 16_000,
  caps: { tools: true, parallelTools: true, reasoning: true },
};
function req(over: Partial<NormalizedRequest> = {}): NormalizedRequest {
  return {
    model,
    system: [],
    messages: [{ id: "u", role: "user", content: [{ type: "text", text: "hi" }] }],
    tools: [],
    toolChoice: "auto",
    maxOutputTokens: 512,
    metadata: { sessionId: "s", agentId: "main", role: "main" },
    ...over,
  };
}

describe("openai-chat parsing (P06-T08)", () => {
  it("tool-call deltas without index accumulate into one call", async () => {
    const events = await drain(
      parseOpenAIChatStream(
        chunks(
          {
            choices: [
              {
                index: 0,
                delta: { tool_calls: [{ id: "a", function: { name: "x", arguments: '{"p":' } }] },
              },
            ],
          },
          { choices: [{ index: 0, delta: { tool_calls: [{ function: { arguments: "1}" } }] } }] },
          { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
          "data: [DONE]\n\n",
        ),
        { model: "m", provider: "openrouter" },
      ),
    );
    const end = events.find((e): e is Extract<StreamEvent, { type: "end" }> => e.type === "end");
    const calls = end?.message.content.filter((b) => b.type === "tool_call") ?? [];
    expect(calls).toEqual([{ type: "tool_call", id: "a", name: "x", args: { p: 1 } }]);
  });

  it("a new id without index starts a second call", async () => {
    const events = await drain(
      parseOpenAIChatStream(
        chunks(
          {
            choices: [
              { delta: { tool_calls: [{ id: "a", function: { name: "x", arguments: "{}" } }] } },
            ],
          },
          {
            choices: [
              { delta: { tool_calls: [{ id: "b", function: { name: "y", arguments: "{}" } }] } },
            ],
          },
          { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
        ),
        { model: "m", provider: "openrouter" },
      ),
    );
    const end = events.find((e): e is Extract<StreamEvent, { type: "end" }> => e.type === "end");
    expect(end?.message.content.map((b) => (b as { id?: string }).id)).toEqual(["a", "b"]);
  });

  it("maps DeepSeek prompt_cache_hit_tokens to cacheReadTokens", async () => {
    const events = await drain(
      parseOpenAIChatStream(
        chunks({
          choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }],
          usage: {
            prompt_tokens: 100,
            completion_tokens: 5,
            prompt_cache_hit_tokens: 64,
            prompt_cache_miss_tokens: 36,
          },
        }),
        { model: "deepseek-chat", provider: "deepseek" },
      ),
    );
    const usage = events.find(
      (e): e is Extract<StreamEvent, { type: "usage" }> => e.type === "usage",
    );
    expect(usage?.usage.cacheReadTokens).toBe(64);
  });
});

describe("openai-chat errors and repair (P06-T08)", () => {
  it("classifies only real context overflows as CONTEXT_OVERFLOW", () => {
    const body = (message: string, code?: string) =>
      JSON.stringify({ error: { message, ...(code ? { code } : {}) } });
    expect(
      parseOpenAIChatError(400, body("This model's maximum context length is 8192 tokens.")).code,
    ).toBe("CONTEXT_OVERFLOW");
    expect(parseOpenAIChatError(400, body("too long", "context_length_exceeded")).code).toBe(
      "CONTEXT_OVERFLOW",
    );
    expect(
      parseOpenAIChatError(
        400,
        body(
          "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.",
        ),
      ).code,
    ).toBe("PROVIDER_REQUEST/param");
  });

  it("repairs an unsupported max_tokens by resending max_completion_tokens", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchFn: typeof fetch = async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      if (bodies.length === 1) {
        return new Response(
          JSON.stringify({
            error: {
              message:
                "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.",
              code: "unsupported_parameter",
            },
          }),
          { status: 400 },
        );
      }
      return new Response(
        'data: {"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        { status: 200 },
      );
    };
    const client = createHttpModelClient({
      resolvedProvider: { def: deepseekProvider, apiKey: "sk", headers: {} },
      fetchFn,
    });
    const events = await drain(streamWithRetryAndFallback({ modelClient: client, request: req() }));
    expect(events.some((e) => e.type === "end")).toBe(true);
    expect(bodies[0]?.max_tokens).toBe(512);
    expect(bodies[1]?.max_tokens).toBeUndefined();
    expect(bodies[1]?.max_completion_tokens).toBe(512);
  });
});

describe("openai-chat effort (P06-T08)", () => {
  it("default map never sends max and keeps each level", () => {
    expect(mapOpenAIEffort("minimal")).toBe("minimal");
    expect(mapOpenAIEffort("low")).toBe("low");
    expect(mapOpenAIEffort("medium")).toBe("medium");
    expect(mapOpenAIEffort("high")).toBe("high");
    expect(mapOpenAIEffort("max")).toBeUndefined();
    expect(buildOpenAIChatRequest(req({ effort: "max" })).reasoning_effort).toBeUndefined();
  });

  it("uses the catalog mapping when the model has one, and nothing for non-reasoning models", () => {
    const mapped: ModelInfo = {
      ...model,
      caps: {
        ...model.caps,
        reasoning: {
          param: "reasoning_effort",
          levels: { minimal: null, low: "low", medium: "medium", high: "high", max: null },
          canDisable: false,
          crossModelReplay: false,
        },
      },
    };
    expect(buildOpenAIChatRequest(req({ model: mapped, effort: "high" })).reasoning_effort).toBe(
      "high",
    );
    expect(
      buildOpenAIChatRequest(req({ model: mapped, effort: "minimal" })).reasoning_effort,
    ).toBeUndefined();
    const plain = { ...model, caps: { ...model.caps, reasoning: false } };
    expect(
      buildOpenAIChatRequest(req({ model: plain, effort: "high" })).reasoning_effort,
    ).toBeUndefined();
  });
});
