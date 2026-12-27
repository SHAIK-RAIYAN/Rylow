import { describe, expect, it } from "vitest";
import { parseAnthropicStream } from "../../src/codecs/anthropic-messages.js";
import { parseGeminiStream } from "../../src/codecs/google-genai.js";
import { parseOpenAIChatStream } from "../../src/codecs/openai-chat.js";
import { parseOpenAIResponsesStream } from "../../src/codecs/openai-responses.js";
import { streamWithRetryAndFallback } from "../../src/error-taxonomy.js";
import type { ModelClient, NormalizedRequest, StreamEvent } from "../../src/types.js";

// P06-T01: provider errors that arrive mid-stream reject the stream, and a body
// that ends without the codec's terminal marker is a retryable truncation.

async function* chunks(...parts: string[]): AsyncIterable<string> {
  for (const p of parts) yield p;
}

async function drain(stream: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const e of stream) events.push(e);
  return events;
}

const anthropicStart =
  'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","model":"claude-x","usage":{"input_tokens":5}}}\n\n' +
  'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n' +
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello"}}\n\n';

describe("mid-stream provider errors (P06-T01)", () => {
  it("anthropic: event: error with overloaded_error rejects with a retryable error", async () => {
    const body = chunks(
      anthropicStart,
      'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n',
    );
    await expect(drain(parseAnthropicStream(body, { model: "claude-x" }))).rejects.toMatchObject({
      retryable: true,
    });
  });

  it("anthropic: invalid_request_error mid-stream is not retryable", async () => {
    const body = chunks(
      anthropicStart,
      'event: error\ndata: {"type":"error","error":{"type":"invalid_request_error","message":"bad"}}\n\n',
    );
    await expect(drain(parseAnthropicStream(body, { model: "claude-x" }))).rejects.toMatchObject({
      retryable: false,
    });
  });

  it("chat: an error chunk after content rejects", async () => {
    const body = chunks(
      'data: {"id":"c1","model":"m","choices":[{"index":0,"delta":{"content":"Hi"}}]}\n\n',
      'data: {"error":{"message":"upstream","code":502}}\n\n',
    );
    await expect(
      drain(parseOpenAIChatStream(body, { model: "m", provider: "openrouter" })),
    ).rejects.toMatchObject({ retryable: true, cause: { status: 502 } });
  });

  it("responses: an error event rejects", async () => {
    const body = chunks(
      'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Hi"}\n\n',
      'event: error\ndata: {"type":"error","code":"server_error","message":"boom"}\n\n',
    );
    await expect(drain(parseOpenAIResponsesStream(body, { model: "m" }))).rejects.toMatchObject({
      retryable: true,
    });
  });

  it("gemini: an error object in the stream rejects", async () => {
    const body = chunks(
      'data: {"candidates":[{"content":{"parts":[{"text":"Hi"}]}}]}\n\n',
      'data: {"error":{"code":503,"message":"overloaded","status":"UNAVAILABLE"}}\n\n',
    );
    await expect(drain(parseGeminiStream(body, { model: "gemini-x" }))).rejects.toMatchObject({
      retryable: true,
    });
  });
});

describe("truncated streams (P06-T01)", () => {
  const truncated = { code: "PROVIDER_STREAM_TRUNCATED", retryable: true };

  it("anthropic: content then EOF without message_stop", async () => {
    await expect(
      drain(parseAnthropicStream(chunks(anthropicStart), { model: "claude-x" })),
    ).rejects.toMatchObject(truncated);
  });

  it("chat: content then EOF without [DONE] or finish_reason", async () => {
    const body = chunks('data: {"id":"c1","choices":[{"index":0,"delta":{"content":"Hi"}}]}\n\n');
    await expect(drain(parseOpenAIChatStream(body, { model: "m" }))).rejects.toMatchObject(
      truncated,
    );
  });

  it("chat: finish_reason without [DONE] is complete", async () => {
    const body = chunks(
      'data: {"id":"c1","choices":[{"index":0,"delta":{"content":"Hi"},"finish_reason":"stop"}]}\n\n',
    );
    const events = await drain(parseOpenAIChatStream(body, { model: "m" }));
    expect(events.at(-1)?.type).toBe("end");
  });

  it("responses: content then EOF without response.completed", async () => {
    const body = chunks(
      'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Hi"}\n\n',
    );
    await expect(drain(parseOpenAIResponsesStream(body, { model: "m" }))).rejects.toMatchObject(
      truncated,
    );
  });

  it("gemini: content then EOF without finishReason", async () => {
    const body = chunks('data: {"candidates":[{"content":{"parts":[{"text":"Hi"}]}}]}\n\n');
    await expect(drain(parseGeminiStream(body, { model: "gemini-x" }))).rejects.toMatchObject(
      truncated,
    );
  });
});

describe("streamWithRetryAndFallback after partial output (P06-T01)", () => {
  const request = {
    model: { id: "m", provider: "p" },
    messages: [],
  } as unknown as NormalizedRequest;

  it("restarts after a mid-stream failure and tells the consumer to drop the partial text", async () => {
    let calls = 0;
    const client: ModelClient = {
      async *stream() {
        calls += 1;
        yield { type: "start", model: "m" };
        if (calls === 1) {
          yield { type: "text.delta", text: "partial" };
          throw Object.assign(new Error("Overloaded"), { status: 529 });
        }
        yield { type: "text.delta", text: "whole" };
      },
    };
    const seen: string[] = [];
    for await (const e of streamWithRetryAndFallback({
      modelClient: client,
      request,
      routing: { retryBaseMs: 1, retryCapMs: 1 },
    })) {
      if (e.type === "text.delta") seen.push(e.text);
      if (e.type === "reset") seen.length = 0;
    }
    expect(calls).toBe(2);
    expect(seen).toEqual(["whole"]);
  });

  it("gives up after maxMidStreamRetries and surfaces the error", async () => {
    let calls = 0;
    const client: ModelClient = {
      async *stream() {
        calls += 1;
        yield { type: "text.delta", text: "partial" };
        throw Object.assign(new Error("Overloaded"), { status: 529 });
      },
    };
    const run = async () => {
      for await (const _ of streamWithRetryAndFallback({
        modelClient: client,
        request,
        routing: { retryBaseMs: 1, retryCapMs: 1, maxMidStreamRetries: 1 },
      })) {
        // drain
      }
    };
    await expect(run()).rejects.toMatchObject({ retryable: true });
    expect(calls).toBe(2);
  });

  it("never restarts a non-retryable mid-stream failure", async () => {
    let calls = 0;
    const client: ModelClient = {
      async *stream() {
        calls += 1;
        yield { type: "text.delta", text: "partial" };
        throw Object.assign(new Error("bad"), { status: 400 });
      },
    };
    const run = async () => {
      for await (const _ of streamWithRetryAndFallback({ modelClient: client, request })) {
        // drain
      }
    };
    await expect(run()).rejects.toMatchObject({ retryable: false });
    expect(calls).toBe(1);
  });

  it("still retries a failure that happened before any output", async () => {
    let calls = 0;
    const client: ModelClient = {
      async *stream() {
        calls += 1;
        yield { type: "start", model: "m" };
        if (calls === 1) throw Object.assign(new Error("Overloaded"), { status: 529 });
        yield { type: "text.delta", text: "ok" };
      },
    };
    const events = [];
    for await (const e of streamWithRetryAndFallback({
      modelClient: client,
      request,
      routing: { retryBaseMs: 1, retryCapMs: 1 },
    })) {
      events.push(e);
    }
    expect(calls).toBe(2);
    expect(events.filter((e) => e.type === "text.delta")).toHaveLength(1);
  });
});
