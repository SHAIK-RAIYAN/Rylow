import { describe, expect, it } from "vitest";
import {
  encodeAnthropicHistory,
  parseAnthropicError,
} from "../../src/codecs/anthropic-messages.js";
import { buildGeminiRequest, encodeGeminiHistory } from "../../src/codecs/google-genai.js";
import { parseOpenAIChatStream } from "../../src/codecs/openai-chat.js";
import { parseOpenAIResponsesError } from "../../src/codecs/openai-responses.js";
import { RequestGuard } from "../../src/http-guard.js";
import type { ModelInfo, NormalizedRequest, StreamEvent } from "../../src/types.js";

async function collect(gen: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const e of gen) out.push(e);
  return out;
}

const sse = (...chunks: unknown[]): string[] => [
  ...chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`),
  "data: [DONE]\n\n",
];

async function* lines(parts: string[]): AsyncGenerator<string> {
  for (const p of parts) yield p;
}

const model: ModelInfo = {
  id: "gemini-2.5-flash",
  name: "g",
  provider: "google",
  family: "google-genai",
  contextWindow: 1_000_000,
  maxOutput: 8192,
  caps: { tools: true, parallelTools: true, reasoning: false },
};

const baseReq = (over: Partial<NormalizedRequest> = {}): NormalizedRequest => ({
  model,
  system: [],
  messages: [{ id: "m1", role: "user", content: [{ type: "text", text: "hi" }] }],
  tools: [],
  toolChoice: "auto",
  maxOutputTokens: 1000,
  ...over,
});

describe("UX4-AI-05: parallel tool calls that share a wire index", () => {
  it("keeps calls with distinct ids apart even when the server reports index 0 for all", async () => {
    const events = await collect(
      parseOpenAIChatStream(
        lines(
          sse(
            {
              id: "1",
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_a",
                        function: { name: "read", arguments: '{"p":"a"}' },
                      },
                    ],
                  },
                },
              ],
            },
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_b",
                        function: { name: "grep", arguments: '{"q":"b"}' },
                      },
                    ],
                  },
                },
              ],
            },
            { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
          ),
        ),
        { model: "m", provider: "ollama" },
      ),
    );
    const ends = events.filter((e) => e.type === "tool_call.end");
    expect(ends).toHaveLength(2);
    expect(ends.map((e) => (e.type === "tool_call.end" ? e.args : null))).toEqual([
      { p: "a" },
      { q: "b" },
    ]);
    const end = events.at(-1);
    if (end?.type !== "end") throw new Error("no end");
    expect(end.message.content.filter((b) => b.type === "tool_call").map((b) => b.name)).toEqual([
      "read",
      "grep",
    ]);
  });

  it("still joins argument fragments of one call whose later chunks repeat or omit the id", async () => {
    const events = await collect(
      parseOpenAIChatStream(
        lines(
          sse(
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      { index: 0, id: "call_a", function: { name: "read", arguments: '{"p"' } },
                    ],
                  },
                },
              ],
            },
            {
              choices: [
                {
                  delta: {
                    tool_calls: [{ index: 0, id: "call_a", function: { arguments: ':"a"}' } }],
                  },
                },
              ],
            },
            {
              choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: "" } }] } }],
            },
            { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
          ),
        ),
        { model: "m" },
      ),
    );
    const ends = events.filter((e) => e.type === "tool_call.end");
    expect(ends).toHaveLength(1);
    expect(ends[0]).toMatchObject({ args: { p: "a" }, valid: true });
  });
});

describe("UX4-AI-06: RequestGuard total deadline", () => {
  it("does not leave an idle timer armed that rejects later, unhandled", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => unhandled.push(e);
    process.on("unhandledRejection", onUnhandled);
    try {
      const guard = new RequestGuard({
        provider: "p",
        totalTimeoutMs: 15,
        idleTimeoutMs: 60,
        firstChunkTimeoutMs: 60,
      });
      await guard.fetch((async () => new Response("x")) as typeof fetch, "http://x", {});
      async function* body(): AsyncGenerator<string> {
        yield "a";
        await new Promise((r) => setTimeout(r, 40)); // total deadline passes here
        yield "b";
      }
      const seen: string[] = [];
      await expect(
        (async () => {
          for await (const c of guard.watch(body())) seen.push(c);
        })(),
      ).rejects.toMatchObject({ retryable: true });
      expect(seen).toEqual(["a", "b"].slice(0, seen.length));
      // Longer than the idle timeout: a leaked timer would have fired by now.
      await new Promise((r) => setTimeout(r, 120));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});

describe("UX4-AI-07: provider-aware error mapping", () => {
  it("names the provider on Anthropic-compatible HTTP errors", () => {
    const err = parseAnthropicError(
      { status: 401, statusText: "Unauthorized" },
      JSON.stringify({ error: { type: "authentication_error", message: "bad key" } }),
      "moonshot",
    );
    expect(err.userMessage).toContain("'moonshot'");
    expect(err.cause?.provider).toBe("moonshot");
  });

  it("reads Chat-style string and detail error bodies on the Responses endpoint", () => {
    const res = { status: 400, statusText: "Bad Request" };
    expect(
      parseOpenAIResponsesError(res, JSON.stringify({ error: "model is bad" }), "xai").detail,
    ).toBe("model is bad");
    const err = parseOpenAIResponsesError(
      { status: 401, statusText: "x" },
      JSON.stringify({ error: { message: "nope", code: "invalid_api_key" } }),
      "openai",
    );
    expect(err.cause?.provider).toBe("openai");
  });
});

describe("UX4-AI-08: Anthropic text blocks", () => {
  it("never sends empty or whitespace-only text blocks", () => {
    const wire = encodeAnthropicHistory(
      [
        {
          id: "u",
          role: "user",
          content: [
            { type: "text", text: "  " },
            { type: "text", text: "real" },
          ],
        },
        { id: "a", role: "assistant", content: [{ type: "text", text: "" }] },
      ],
      { ...model, provider: "anthropic", family: "anthropic-messages" },
    );
    expect(wire).toEqual([{ role: "user", content: [{ type: "text", text: "real" }] }]);
  });
});

describe("UX4-AI-09: Gemini request details", () => {
  it("sends tool result text (not JSON of the parts) and falls back to the result's own name", () => {
    const { contents } = encodeGeminiHistory(
      [
        {
          id: "t",
          role: "tool",
          content: [
            {
              type: "tool_result",
              toolCallId: "orphan",
              name: "read_file",
              ok: true,
              content: [{ type: "text", text: "file body" }],
            },
          ],
        },
      ],
      "gemini-2.5-flash",
    );
    const fr = contents[0]?.parts[0]?.functionResponse;
    expect(fr?.name).toBe("read_file");
    expect(String(fr?.response.output)).toContain("file body");
    expect(String(fr?.response.output)).not.toContain('"type"');
  });

  it("omits maxOutputTokens when none is set and cleans the response schema", () => {
    const { body } = buildGeminiRequest(
      baseReq({
        maxOutputTokens: 0,
        responseFormat: {
          type: "json_schema",
          name: "r",
          schema: {
            $schema: "http://json-schema.org/draft-07/schema#",
            type: "object",
            additionalProperties: false,
            properties: { a: { type: "string" } },
          },
        },
      }),
    );
    expect(body.generationConfig?.maxOutputTokens).toBeUndefined();
    expect(body.generationConfig?.responseSchema).toEqual({
      type: "object",
      properties: { a: { type: "string" } },
    });
  });
});
