import type { Message } from "@rylow/protocol";
import { normalizeModelInfo } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import {
  buildAnthropicRequest,
  parseAnthropicStream,
} from "../../src/codecs/anthropic-messages.js";
import {
  buildOpenAIResponsesRequest,
  encodeResponsesHistory,
  parseOpenAIResponsesStream,
} from "../../src/codecs/openai-responses.js";
import { calculateTokenCost, priceUsage } from "../../src/meter.js";
import type { ModelInfo, NormalizedRequest, StreamEvent } from "../../src/types.js";

function model(family: ModelInfo["family"], provider: string): ModelInfo {
  return {
    id: "m",
    name: "m",
    provider,
    family,
    contextWindow: 100_000,
    maxOutput: 8_000,
    caps: { tools: true, parallelTools: true, reasoning: false },
  };
}
const req = (m: ModelInfo, over: Partial<NormalizedRequest> = {}): NormalizedRequest =>
  ({
    model: m,
    system: [{ text: "sys", cacheHint: true }],
    messages: [{ id: "u", role: "user", content: [{ type: "text", text: "hi" }] }],
    tools: [{ name: "t", description: "d", inputSchema: { type: "object" } }],
    toolChoice: "auto",
    maxOutputTokens: 1000,
    metadata: { sessionId: "sess-1", agentId: "main", role: "main" },
    ...over,
  }) as NormalizedRequest;

async function* sse(...frames: unknown[]): AsyncIterable<string> {
  for (const f of frames) yield `data: ${JSON.stringify(f)}\n\n`;
}

describe("openai responses cache key and phase", () => {
  it("sends the session id as prompt_cache_key to OpenAI only", () => {
    expect(
      buildOpenAIResponsesRequest(req(model("openai-responses", "openai"))).prompt_cache_key,
    ).toBe("sess-1");
    expect(
      buildOpenAIResponsesRequest(req(model("openai-responses", "xai"))).prompt_cache_key,
    ).toBeUndefined();
  });

  it("stores the message phase and replays it", async () => {
    const events: StreamEvent[] = [];
    for await (const e of parseOpenAIResponsesStream(
      sse(
        { type: "response.created", response: { id: "r" } },
        {
          type: "response.output_item.done",
          output_index: 0,
          item: {
            type: "message",
            phase: "commentary",
            content: [{ type: "output_text", text: "Looking." }],
          },
        },
        { type: "response.completed", response: { status: "completed" } },
      ),
      { model: "m" },
    )) {
      events.push(e);
    }
    const end = events.at(-1);
    const blocks = end?.type === "end" ? end.message.content : [];
    expect(blocks[0]).toMatchObject({ type: "text", phase: "commentary" });
    const items = encodeResponsesHistory(
      [{ id: "a", role: "assistant", content: blocks }] as unknown as Message[],
      model("openai-responses", "openai"),
    );
    expect(items[0]).toMatchObject({ type: "message", role: "assistant", phase: "commentary" });
  });
});

describe("anthropic 1h cache TTL", () => {
  const m = model("anthropic-messages", "anthropic");

  it("defaults to no ttl field (5 minutes)", () => {
    expect(JSON.stringify(buildAnthropicRequest(req(m)))).not.toContain('"ttl"');
  });

  it("sets ttl 1h on every breakpoint when asked", () => {
    const p = buildAnthropicRequest(req(m, { providerOptions: { anthropicCacheTtl: "1h" } }));
    const text = JSON.stringify(p);
    const breakpoints = text.match(/"cache_control":\{[^}]*\}/g) ?? [];
    expect(breakpoints.length).toBeGreaterThan(0);
    for (const b of breakpoints) expect(b).toContain('"ttl":"1h"');
  });

  it("parses the 5m/1h cache_creation split and prices 1h writes at 2x input", async () => {
    const ev = (n: string, d: unknown) => `event: ${n}\ndata: ${JSON.stringify(d)}\n\n`;
    let usage: StreamEvent | undefined;
    for await (const e of parseAnthropicStream(
      (async function* () {
        yield ev("message_start", {
          type: "message_start",
          message: {
            id: "m",
            usage: {
              input_tokens: 10,
              cache_creation_input_tokens: 2_000_000,
              cache_creation: {
                ephemeral_5m_input_tokens: 1_000_000,
                ephemeral_1h_input_tokens: 1_000_000,
              },
            },
          },
        });
        yield ev("message_delta", {
          type: "message_delta",
          delta: { stop_reason: "end_turn" },
          usage: { output_tokens: 1 },
        });
        yield ev("message_stop", { type: "message_stop" });
      })(),
      { model: "c" },
    )) {
      if (e.type === "usage") usage = e;
    }
    const u = usage?.type === "usage" ? usage.usage : undefined;
    expect(u).toMatchObject({ cacheWriteTokens: 2_000_000, cacheWrite1hTokens: 1_000_000 });

    const priced = normalizeModelInfo({
      ref: "anthropic/c",
      pricing: {
        currency: "USD",
        inputPerM: 4,
        outputPerM: 20,
        cacheWritePerM: 5,
        asOf: "x",
        source: "t",
      },
    });
    // 1M at the 5m write rate ($5) + 1M at 2x input ($8) + 10 input tokens + 1 output token
    const base = calculateTokenCost(priced, {
      input: 10,
      output: 1,
      cacheRead: 0,
      cacheWrite: 1_000_000,
    });
    const full = priceUsage(priced, u as never, "anthropic-messages");
    expect(full.costUsd).toBeCloseTo((base.costUsd ?? 0) + 8, 5);
  });
});
