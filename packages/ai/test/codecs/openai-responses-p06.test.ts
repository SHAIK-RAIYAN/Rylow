import { describe, expect, it } from "vitest";
import { createHttpModelClient, isModelNotFound } from "../../src/client.js";
import {
  buildOpenAIResponsesRequest,
  encodeResponsesHistory,
  parseOpenAIResponsesStream,
} from "../../src/codecs/openai-responses.js";
import { openaiProvider } from "../../src/providers/openai.js";
import type { ModelInfo, NormalizedRequest, StreamEvent } from "../../src/types.js";

// P06-T06: Responses codec — incomplete responses, usage field names, replayed
// reasoning item shape (summary array + original id), unsupported params,
// documented compaction shape, catalog-gated effort, chat fallback gating.

async function* chunks(...parts: string[]): AsyncIterable<string> {
  for (const p of parts) yield p;
}
async function drain(stream: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const e of stream) events.push(e);
  return events;
}

const model: ModelInfo = {
  id: "gpt-5",
  name: "GPT-5",
  provider: "openai",
  family: "openai-responses",
  contextWindow: 400_000,
  maxOutput: 128_000,
  caps: {
    tools: true,
    parallelTools: true,
    reasoning: {
      param: "reasoning.effort",
      levels: { minimal: "minimal", low: "low", medium: "medium", high: "high", max: null },
      canDisable: false,
      crossModelReplay: false,
    },
  },
};

function req(over: Partial<NormalizedRequest> = {}): NormalizedRequest {
  return {
    model,
    system: [],
    messages: [{ id: "u", role: "user", content: [{ type: "text", text: "hi" }] }],
    tools: [],
    toolChoice: "auto",
    maxOutputTokens: 256,
    metadata: { sessionId: "s", agentId: "main", role: "main" },
    ...over,
  };
}

describe("responses stream parsing (P06-T06)", () => {
  it("response.incomplete with max_output_tokens maps to max_tokens and reads usage details", async () => {
    const body = chunks(
      `event: response.incomplete\ndata: ${JSON.stringify({
        type: "response.incomplete",
        response: {
          status: "incomplete",
          incomplete_details: { reason: "max_output_tokens" },
          usage: {
            input_tokens: 10,
            output_tokens: 5,
            input_tokens_details: { cached_tokens: 4 },
            output_tokens_details: { reasoning_tokens: 2 },
          },
        },
      })}\n\n`,
    );
    const events = await drain(parseOpenAIResponsesStream(body, { model: "gpt-5" }));
    const end = events.find((e): e is Extract<StreamEvent, { type: "end" }> => e.type === "end");
    const usage = events.find(
      (e): e is Extract<StreamEvent, { type: "usage" }> => e.type === "usage",
    )?.usage;
    expect(end?.stopReason).toBe("max_tokens");
    expect(usage?.cacheReadTokens).toBe(4);
    expect(usage?.reasoningTokens).toBe(2);
  });

  it("a reasoning item round-trips with its id and a summary_text array", async () => {
    const body = chunks(
      `event: response.output_item.done\ndata: ${JSON.stringify({
        type: "response.output_item.done",
        output_index: 0,
        item: {
          id: "rs_123",
          type: "reasoning",
          encrypted_content: "ENC",
          summary: [{ type: "summary_text", text: "Plan the edit." }],
        },
      })}\n\n`,
      `event: response.completed\ndata: ${JSON.stringify({
        type: "response.completed",
        response: { status: "completed" },
      })}\n\n`,
    );
    const events = await drain(parseOpenAIResponsesStream(body, { model: "gpt-5" }));
    const end = events.find((e): e is Extract<StreamEvent, { type: "end" }> => e.type === "end");
    const items = encodeResponsesHistory(end ? [end.message] : [], model);
    expect(items).toEqual([
      {
        type: "reasoning",
        id: "rs_123",
        encrypted_content: "ENC",
        summary: [{ type: "summary_text", text: "Plan the edit." }],
      },
    ]);
  });
});

describe("responses request building (P06-T06)", () => {
  it("never sends stop, presence_penalty or frequency_penalty", () => {
    const payload = buildOpenAIResponsesRequest(
      req({ stop: ["X"], presencePenalty: 0.5, frequencyPenalty: 0.5 }),
    ) as unknown as Record<string, unknown>;
    expect(payload.stop).toBeUndefined();
    expect(payload.presence_penalty).toBeUndefined();
    expect(payload.frequency_penalty).toBeUndefined();
  });

  it("maps effort through the catalog and never passes an unmapped level", () => {
    expect(buildOpenAIResponsesRequest(req({ effort: "high" })).reasoning?.effort).toBe("high");
    expect(buildOpenAIResponsesRequest(req({ effort: "max" })).reasoning?.effort).toBeUndefined();
    const bare = { ...model, caps: { ...model.caps, reasoning: true } };
    expect(
      buildOpenAIResponsesRequest(req({ model: bare, effort: "max" })).reasoning?.effort,
    ).toBeUndefined();
    expect(
      buildOpenAIResponsesRequest(req({ model: bare, effort: "max" }), {
        effortParam: { path: "reasoning.effort", values: { max: "xhigh" } },
      }).reasoning?.effort,
    ).toBe("xhigh");
  });

  it("sends context_management as a compaction array", () => {
    const payload = buildOpenAIResponsesRequest(
      req({ providerOptions: { compactThreshold: 200000 } }),
    );
    expect(payload.context_management).toEqual([{ type: "compaction", compact_threshold: 200000 }]);
  });
});

describe("responses -> chat fallback (P06-T06)", () => {
  it("does not fall back when the 404 is model_not_found", async () => {
    expect(isModelNotFound('{"error":{"code":"model_not_found","message":"x"}}')).toBe(true);
    expect(isModelNotFound("Not Found")).toBe(false);

    const urls: string[] = [];
    const fetchFn: typeof fetch = async (url) => {
      urls.push(String(url));
      return new Response(
        '{"error":{"code":"model_not_found","message":"The model gpt-x does not exist"}}',
        { status: 404 },
      );
    };
    const client = createHttpModelClient({
      resolvedProvider: { def: openaiProvider, apiKey: "sk", headers: {} },
      fetchFn,
    });
    await expect(drain(client.stream(req()))).rejects.toMatchObject({
      code: "PROVIDER_MODEL_NOT_FOUND",
    });
    expect(urls).toHaveLength(1);
  });

  it("falls back when /responses itself is missing", async () => {
    const urls: string[] = [];
    const fetchFn: typeof fetch = async (url) => {
      urls.push(String(url));
      if (String(url).endsWith("/responses")) return new Response("Not Found", { status: 404 });
      return new Response(
        'data: {"id":"c","model":"gpt-5","choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        { status: 200 },
      );
    };
    const client = createHttpModelClient({
      resolvedProvider: { def: openaiProvider, apiKey: "sk", headers: {} },
      fetchFn,
    });
    const events = await drain(client.stream(req()));
    expect(urls.map((u) => u.split("/").pop())).toEqual(["responses", "completions"]);
    expect(events.some((e) => e.type === "end")).toBe(true);
  });
});
