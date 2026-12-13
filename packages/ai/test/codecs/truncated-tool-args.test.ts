import { describe, expect, it } from "vitest";
import { parseAnthropicStream } from "../../src/codecs/anthropic-messages.js";
import { parseOpenAIChatStream, parseToolArgs } from "../../src/codecs/openai-chat.js";
import { parseOpenAIResponsesStream } from "../../src/codecs/openai-responses.js";
import type { StreamEvent } from "../../src/types.js";

// P06-T03: tool-call args that only parse after repairJson closed them were cut
// off by the output limit, so codecs never report them as valid calls.

async function* chunks(...parts: string[]): AsyncIterable<string> {
  for (const p of parts) yield p;
}

async function drain(stream: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const e of stream) events.push(e);
  return events;
}

type ToolEnd = Extract<StreamEvent, { type: "tool_call.end" }>;
const toolEnds = (events: StreamEvent[]) =>
  events.filter((e): e is ToolEnd => e.type === "tool_call.end");
const endOf = (events: StreamEvent[]) =>
  events.find((e): e is Extract<StreamEvent, { type: "end" }> => e.type === "end");

const anthropicHead =
  'event: message_start\ndata: {"type":"message_start","message":{"id":"m","model":"claude-x","usage":{"input_tokens":5}}}\n\n' +
  'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"t1","name":"write_file","input":{}}}\n\n' +
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"a\\",\\"content\\":\\"abc"}}\n\n';
const blockStop = 'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n';
const stopWith = (reason: string) =>
  `event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"${reason}"},"usage":{"output_tokens":5}}\n\n` +
  'event: message_stop\ndata: {"type":"message_stop"}\n\n';

describe("truncated tool args (P06-T03)", () => {
  it("parseToolArgs reports when repair was needed", () => {
    expect(parseToolArgs('{"a":1}')).toEqual({ args: { a: 1 }, valid: true, repaired: false });
    expect(parseToolArgs('{"a":"x')).toEqual({ args: { a: "x" }, valid: true, repaired: true });
  });

  it("anthropic: cut-off input_json_delta then max_tokens is not valid", async () => {
    const events = await drain(
      parseAnthropicStream(chunks(anthropicHead, stopWith("max_tokens")), { model: "claude-x" }),
    );
    const ends = toolEnds(events);
    expect(ends).toHaveLength(1);
    expect(ends[0]?.valid).toBe(false);
    // The call stays in the message so the loop can answer it with an error.
    expect(endOf(events)?.stopReason).toBe("max_tokens");
    expect(endOf(events)?.message.content.map((b) => b.type)).toEqual(["tool_call"]);
  });

  it("anthropic: repaired args closed by content_block_stop then max_tokens is not valid", async () => {
    const events = await drain(
      parseAnthropicStream(chunks(anthropicHead, blockStop, stopWith("max_tokens")), {
        model: "claude-x",
      }),
    );
    expect(toolEnds(events).map((e) => e.valid)).toEqual([false]);
  });

  it("anthropic: an unterminated tool block without max_tokens is a truncated stream", async () => {
    await expect(
      drain(
        parseAnthropicStream(chunks(anthropicHead, stopWith("tool_use")), { model: "claude-x" }),
      ),
    ).rejects.toMatchObject({ code: "PROVIDER_STREAM_TRUNCATED" });
  });

  it("chat: repaired args with finish_reason length are not valid", async () => {
    const body = chunks(
      'data: {"id":"c","model":"m","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"write_file","arguments":"{\\"path\\":\\"a\\",\\"content\\":\\"ab"}}]}}]}\n\n',
      'data: {"id":"c","model":"m","choices":[{"index":0,"delta":{},"finish_reason":"length"}]}\n\n',
      "data: [DONE]\n\n",
    );
    const events = await drain(parseOpenAIChatStream(body, { model: "m", provider: "openai" }));
    expect(toolEnds(events).map((e) => e.valid)).toEqual([false]);
    expect(endOf(events)?.stopReason).toBe("max_tokens");
  });

  it("chat: complete args are valid", async () => {
    const body = chunks(
      'data: {"id":"c","model":"m","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"read_file","arguments":"{\\"path\\":\\"a\\"}"}}]}}]}\n\n',
      'data: {"id":"c","model":"m","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n',
      "data: [DONE]\n\n",
    );
    const events = await drain(parseOpenAIChatStream(body, { model: "m", provider: "openai" }));
    expect(toolEnds(events).map((e) => e.valid)).toEqual([true]);
  });

  it("responses: an incomplete function_call item is not valid", async () => {
    const body = chunks(
      'event: response.output_item.added\ndata: {"type":"response.output_item.added","output_index":0,"item":{"type":"function_call","id":"fc_1","call_id":"call_1","name":"write_file","arguments":""}}\n\n',
      'event: response.output_item.done\ndata: {"type":"response.output_item.done","output_index":0,"item":{"type":"function_call","id":"fc_1","call_id":"call_1","name":"write_file","status":"incomplete","arguments":"{\\"path\\":\\"a\\",\\"content\\":\\"ab"}}\n\n',
      'event: response.incomplete\ndata: {"type":"response.incomplete","response":{"status":"incomplete","incomplete_details":{"reason":"max_output_tokens"}}}\n\n',
    );
    const events = await drain(parseOpenAIResponsesStream(body, { model: "gpt-x" }));
    expect(toolEnds(events).map((e) => e.valid)).toEqual([false]);
  });
});
