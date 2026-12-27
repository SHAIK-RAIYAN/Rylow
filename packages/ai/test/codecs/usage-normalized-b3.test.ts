import { describe, expect, it } from "vitest";
import { parseAnthropicStream } from "../../src/codecs/anthropic-messages.js";
import { parseGeminiStream } from "../../src/codecs/google-genai.js";
import { parseOpenAIChatStream } from "../../src/codecs/openai-chat.js";
import { parseOpenAIResponsesStream } from "../../src/codecs/openai-responses.js";
import type { StreamEvent, Usage } from "../../src/types.js";

async function usageOf(stream: AsyncIterable<StreamEvent>): Promise<Usage | undefined> {
  let last: Usage | undefined;
  for await (const e of stream) if (e.type === "usage") last = e.usage;
  return last;
}
async function* data(...frames: unknown[]): AsyncIterable<string> {
  for (const f of frames) yield typeof f === "string" ? f : `data: ${JSON.stringify(f)}\n\n`;
}

// Every codec: inputTokens = uncached input; prompt size = input + cacheRead + cacheWrite.
describe("usage is normalized across codecs", () => {
  it("openai-chat subtracts cached reads from prompt_tokens", async () => {
    const u = await usageOf(
      parseOpenAIChatStream(
        data(
          {
            choices: [{ delta: { content: "x" }, finish_reason: "stop" }],
            usage: {
              prompt_tokens: 1000,
              completion_tokens: 5,
              prompt_tokens_details: { cached_tokens: 600 },
            },
          },
          "data: [DONE]\n\n",
        ),
        { model: "m" },
      ),
    );
    expect(u).toMatchObject({ inputTokens: 400, cacheReadTokens: 600, outputTokens: 5 });
  });

  it("deepseek cache hits are subtracted too", async () => {
    const u = await usageOf(
      parseOpenAIChatStream(
        data(
          {
            choices: [{ delta: { content: "x" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 100, completion_tokens: 1, prompt_cache_hit_tokens: 30 },
          },
          "data: [DONE]\n\n",
        ),
        { model: "m" },
      ),
    );
    expect(u).toMatchObject({ inputTokens: 70, cacheReadTokens: 30 });
  });

  it("openai-responses subtracts cached reads and writes", async () => {
    const u = await usageOf(
      parseOpenAIResponsesStream(
        data({
          type: "response.completed",
          response: {
            status: "completed",
            usage: {
              input_tokens: 1000,
              output_tokens: 7,
              input_tokens_details: { cached_tokens: 500, cache_write_tokens: 100 },
            },
          },
        }),
        { model: "m" },
      ),
    );
    expect(u).toMatchObject({
      inputTokens: 400,
      cacheReadTokens: 500,
      cacheWriteTokens: 100,
    });
  });

  it("gemini subtracts cachedContentTokenCount and adds thoughts to output", async () => {
    const u = await usageOf(
      parseGeminiStream(
        data({
          candidates: [{ content: { parts: [{ text: "x" }] }, finishReason: "STOP" }],
          usageMetadata: {
            promptTokenCount: 900,
            candidatesTokenCount: 10,
            cachedContentTokenCount: 300,
            thoughtsTokenCount: 5,
          },
        }),
        { model: "g" },
      ),
    );
    expect(u).toMatchObject({ inputTokens: 600, cacheReadTokens: 300, outputTokens: 15 });
  });

  it("anthropic keeps input as reported (already uncached)", async () => {
    const u = await usageOf(
      parseAnthropicStream(
        (async function* () {
          const ev = (n: string, d: unknown) => `event: ${n}\ndata: ${JSON.stringify(d)}\n\n`;
          yield ev("message_start", {
            type: "message_start",
            message: {
              id: "m",
              usage: {
                input_tokens: 50,
                cache_read_input_tokens: 400,
                cache_creation_input_tokens: 20,
              },
            },
          });
          yield ev("message_delta", {
            type: "message_delta",
            delta: { stop_reason: "end_turn" },
            usage: { output_tokens: 3 },
          });
          yield ev("message_stop", { type: "message_stop" });
        })(),
        { model: "c" },
      ),
    );
    expect(u).toMatchObject({
      inputTokens: 50,
      cacheReadTokens: 400,
      cacheWriteTokens: 20,
      outputTokens: 3,
    });
  });

  it("never reports negative input when the provider's cache count exceeds the prompt", async () => {
    const u = await usageOf(
      parseOpenAIChatStream(
        data(
          {
            choices: [{ delta: { content: "x" }, finish_reason: "stop" }],
            usage: {
              prompt_tokens: 10,
              completion_tokens: 1,
              prompt_tokens_details: { cached_tokens: 50 },
            },
          },
          "data: [DONE]\n\n",
        ),
        { model: "m" },
      ),
    );
    expect(u?.inputTokens).toBe(0);
  });
});
