import type { Message } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import { buildAnthropicRequest } from "../../src/codecs/anthropic-messages.js";
import {
  buildOpenAIChatRequest,
  encodeHistory,
  parseOpenAIChatStream,
} from "../../src/codecs/openai-chat.js";
import {
  buildOpenAIResponsesRequest,
  encodeResponsesHistory,
} from "../../src/codecs/openai-responses.js";
import type { ModelInfo, NormalizedRequest, StreamEvent } from "../../src/types.js";

function model(family: ModelInfo["family"], caps: Partial<ModelInfo["caps"]> = {}): ModelInfo {
  return {
    id: "m",
    name: "m",
    provider: "p",
    family,
    contextWindow: 100_000,
    maxOutput: 8_000,
    caps: { tools: true, parallelTools: true, reasoning: false, ...caps },
  };
}
const schema = { type: "object", properties: { a: { type: "string" } } };
function req(m: ModelInfo, withFormat: boolean): NormalizedRequest {
  return {
    model: m,
    system: [],
    messages: [{ id: "u", role: "user", content: [{ type: "text", text: "hi" }] }],
    tools: [],
    toolChoice: "none",
    maxOutputTokens: 1000,
    ...(withFormat ? { responseFormat: { type: "json_schema", name: "out", schema } } : {}),
    metadata: { sessionId: "s", agentId: "main", role: "main" },
  } as NormalizedRequest;
}

describe("structured output", () => {
  it("openai-chat sends response_format only for jsonSchema models", () => {
    const on = buildOpenAIChatRequest(req(model("openai-chat", { jsonSchema: true }), true), {});
    expect(on.response_format).toEqual({
      type: "json_schema",
      json_schema: { name: "out", schema, strict: false },
    });
    const off = buildOpenAIChatRequest(req(model("openai-chat"), true), {});
    expect(off.response_format).toBeUndefined();
  });

  it("responses sends text.format", () => {
    const on = buildOpenAIResponsesRequest(
      req(model("openai-responses", { jsonSchema: true }), true),
      {},
    );
    expect(on.text?.format).toMatchObject({ type: "json_schema", name: "out", schema });
    expect(
      buildOpenAIResponsesRequest(req(model("openai-responses"), true), {}).text,
    ).toBeUndefined();
  });

  it("anthropic sends output_config.format next to the effort", () => {
    const on = buildAnthropicRequest(req(model("anthropic-messages", { jsonSchema: true }), true));
    expect(on.output_config?.format).toEqual({ type: "json_schema", schema });
    expect(buildAnthropicRequest(req(model("anthropic-messages"), true)).output_config).toBe(
      undefined,
    );
  });
});

describe("images in OpenAI codecs", () => {
  const msgs = [
    {
      id: "u",
      role: "user",
      content: [
        { type: "text", text: "what is this" },
        { type: "image", mimeType: "image/png", data: "AAAA", alt: "shot.png" },
      ],
    },
  ] as unknown as Message[];

  it("chat: image_url part for vision models, a note for text-only ones", () => {
    const vision = encodeHistory(msgs, {}, "m", false, true);
    const content = vision[0]?.content;
    expect(Array.isArray(content) && content.map((p) => p.type)).toEqual(["text", "image_url"]);
    expect(JSON.stringify(vision)).toContain("data:image/png;base64,AAAA");

    const plain = encodeHistory(msgs, {}, "m", false, false);
    expect(typeof plain[0]?.content).toBe("string");
    expect(plain[0]?.content).toContain("[image omitted: shot.png]");
  });

  it("responses: input_image part for vision models, a note otherwise", () => {
    const vision = encodeResponsesHistory(msgs, model("openai-responses", { vision: true }));
    const first = vision[0];
    expect(first?.type === "message" && Array.isArray(first.content)).toBe(true);
    expect(JSON.stringify(vision)).toContain('"input_image"');

    const plain = encodeResponsesHistory(msgs, model("openai-responses"));
    const p = plain[0];
    expect(p?.type === "message" && typeof p.content === "string").toBe(true);
    expect(JSON.stringify(plain)).toContain("[image omitted: shot.png]");
  });
});

describe("openrouter usage", () => {
  it("takes usage.cost as provider-reported and parses cache writes", async () => {
    async function* s(): AsyncIterable<string> {
      yield `data: ${JSON.stringify({
        choices: [{ delta: { content: "ok" }, finish_reason: "stop" }],
        usage: {
          prompt_tokens: 10,
          completion_tokens: 2,
          prompt_tokens_details: { cached_tokens: 4, cache_write_tokens: 3 },
          cost: 0.00123,
        },
      })}\n\n`;
      yield "data: [DONE]\n\n";
    }
    const events: StreamEvent[] = [];
    for await (const e of parseOpenAIChatStream(s(), { model: "m", provider: "openrouter" })) {
      events.push(e);
    }
    const usage = events.find((e) => e.type === "usage");
    expect(usage?.type === "usage" && usage.usage).toMatchObject({
      costUsd: 0.00123,
      costSource: "provider-reported",
      cacheReadTokens: 4,
      cacheWriteTokens: 3,
    });
  });
});

describe("quirks that are read", () => {
  it("noToolChoice omits tool_choice (Ollama /v1)", () => {
    const base = req(model("openai-chat"), false);
    const r = {
      ...base,
      toolChoice: "auto" as const,
      tools: [{ name: "t", description: "d", inputSchema: {} }],
    };
    expect(buildOpenAIChatRequest(r, {}).tool_choice).toBe("auto");
    expect(buildOpenAIChatRequest(r, { noToolChoice: true }).tool_choice).toBeUndefined();
  });

  it("toolCallIdsMissing mints our own ids even when the server sends one", async () => {
    async function* s(): AsyncIterable<string> {
      yield `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "0", function: { name: "ls", arguments: "{}" } }] } }] })}\n\n`;
      yield `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}\n\n`;
      yield "data: [DONE]\n\n";
    }
    const ids: string[] = [];
    for await (const e of parseOpenAIChatStream(s(), {
      model: "m",
      quirks: { toolCallIdsMissing: true },
    })) {
      if (e.type === "tool_call.start") ids.push(e.id);
    }
    expect(ids).toHaveLength(1);
    expect(ids[0]).not.toBe("0");
  });
});
