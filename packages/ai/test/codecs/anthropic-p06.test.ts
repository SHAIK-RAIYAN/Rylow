import { describe, expect, it } from "vitest";
import {
  buildAnthropicRequest,
  encodeAnthropicHistory,
  parseAnthropicStream,
} from "../../src/codecs/anthropic-messages.js";
import type { ModelInfo, NormalizedRequest, StreamEvent } from "../../src/types.js";

// P06-T05: Anthropic codec — thinking blocks by index (signature-only kept,
// no duplication, arrival order), redacted_thinking replay, catalog-gated
// effort, toolChoice none, stop_sequences and cache breakpoints.

async function* chunks(...parts: string[]): AsyncIterable<string> {
  for (const p of parts) yield p;
}
async function drain(stream: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const e of stream) events.push(e);
  return events;
}
const ev = (type: string, data: unknown) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
const endOf = (events: StreamEvent[]) =>
  events.find((e): e is Extract<StreamEvent, { type: "end" }> => e.type === "end");

const model: ModelInfo = {
  id: "claude-opus-5-5",
  name: "Claude Opus 5.5",
  provider: "anthropic",
  family: "anthropic-messages",
  contextWindow: 1_000_000,
  maxOutput: 128_000,
  caps: {
    tools: true,
    parallelTools: true,
    reasoning: {
      param: "output_config.effort",
      levels: { minimal: null, low: "low", medium: "medium", high: "high", max: "max" },
      canDisable: false,
      crossModelReplay: false,
    },
  },
};

function req(over: Partial<NormalizedRequest> = {}): NormalizedRequest {
  return {
    model,
    system: [{ text: "You are Rylow." }, { text: "Project rules." }],
    messages: [
      { id: "u1", role: "user", content: [{ type: "text", text: "first" }] },
      { id: "a1", role: "assistant", content: [{ type: "text", text: "ok" }] },
      { id: "u2", role: "user", content: [{ type: "text", text: "second" }] },
    ],
    tools: [{ name: "read_file", description: "Read", inputSchema: { type: "object" } }],
    toolChoice: "auto",
    maxOutputTokens: 1024,
    metadata: { sessionId: "s", agentId: "main", role: "main" },
    ...over,
  };
}

const start = ev("message_start", {
  type: "message_start",
  message: { id: "m", model: "claude-opus-5-5", usage: { input_tokens: 3 } },
});
const stop = (reason: string) =>
  ev("message_delta", {
    type: "message_delta",
    delta: { stop_reason: reason },
    usage: { output_tokens: 9 },
  }) + ev("message_stop", { type: "message_stop" });

describe("anthropic stream parsing (P06-T05)", () => {
  it("keeps empty thinking with a signature, in arrival order: reasoning, text, tool_call", async () => {
    const events = await drain(
      parseAnthropicStream(
        chunks(
          start,
          ev("content_block_start", {
            type: "content_block_start",
            index: 0,
            content_block: { type: "thinking", thinking: "" },
          }),
          ev("content_block_delta", {
            type: "content_block_delta",
            index: 0,
            delta: { type: "signature_delta", signature: "sig-abc" },
          }),
          ev("content_block_stop", { type: "content_block_stop", index: 0 }),
          ev("content_block_start", {
            type: "content_block_start",
            index: 1,
            content_block: { type: "text", text: "" },
          }),
          ev("content_block_delta", {
            type: "content_block_delta",
            index: 1,
            delta: { type: "text_delta", text: "Reading it." },
          }),
          ev("content_block_stop", { type: "content_block_stop", index: 1 }),
          ev("content_block_start", {
            type: "content_block_start",
            index: 2,
            content_block: { type: "tool_use", id: "t1", name: "read_file", input: {} },
          }),
          ev("content_block_delta", {
            type: "content_block_delta",
            index: 2,
            delta: { type: "input_json_delta", partial_json: '{"path":"a"}' },
          }),
          ev("content_block_stop", { type: "content_block_stop", index: 2 }),
          stop("tool_use"),
        ),
        { model: "claude-opus-5-5" },
      ),
    );
    const content = endOf(events)?.message.content ?? [];
    expect(content.map((b) => b.type)).toEqual(["reasoning", "text", "tool_call"]);
    const reasoning = content[0] as { signature?: string; text?: string };
    expect(reasoning.signature).toBe("sig-abc");
    expect(reasoning.text).toBe("");
  });

  it("resets thinking per block instead of duplicating it", async () => {
    const thinking = (index: number, text: string, sig: string) =>
      ev("content_block_start", {
        type: "content_block_start",
        index,
        content_block: { type: "thinking", thinking: "" },
      }) +
      ev("content_block_delta", {
        type: "content_block_delta",
        index,
        delta: { type: "thinking_delta", thinking: text },
      }) +
      ev("content_block_delta", {
        type: "content_block_delta",
        index,
        delta: { type: "signature_delta", signature: sig },
      }) +
      ev("content_block_stop", { type: "content_block_stop", index });
    const events = await drain(
      parseAnthropicStream(
        chunks(start, thinking(0, "one", "s1"), thinking(1, "two", "s2"), stop("end_turn")),
        {
          model: "claude-opus-5-5",
        },
      ),
    );
    const blocks = (endOf(events)?.message.content ?? []) as Array<{
      text?: string;
      signature?: string;
    }>;
    expect(blocks.map((b) => [b.text, b.signature])).toEqual([
      ["one", "s1"],
      ["two", "s2"],
    ]);
  });

  it("stores redacted_thinking opaquely and replays it unchanged", async () => {
    const events = await drain(
      parseAnthropicStream(
        chunks(
          start,
          ev("content_block_start", {
            type: "content_block_start",
            index: 0,
            content_block: { type: "redacted_thinking", data: "ENCRYPTED" },
          }),
          ev("content_block_stop", { type: "content_block_stop", index: 0 }),
          ev("content_block_start", {
            type: "content_block_start",
            index: 1,
            content_block: { type: "text", text: "" },
          }),
          ev("content_block_delta", {
            type: "content_block_delta",
            index: 1,
            delta: { type: "text_delta", text: "hi" },
          }),
          ev("content_block_stop", { type: "content_block_stop", index: 1 }),
          stop("end_turn"),
        ),
        { model: "claude-opus-5-5" },
      ),
    );
    const message = endOf(events)?.message;
    expect(message).toBeDefined();
    const wire = encodeAnthropicHistory(message ? [message] : [], model);
    expect(wire[0]?.content).toEqual([
      { type: "redacted_thinking", data: "ENCRYPTED" },
      { type: "text", text: "hi" },
    ]);
  });
});

describe("anthropic request building (P06-T05)", () => {
  it("sends effort only for catalog-mapped levels and never 'minimal'", () => {
    expect(buildAnthropicRequest(req({ effort: "high" })).output_config).toEqual({
      effort: "high",
    });
    expect(buildAnthropicRequest(req({ effort: "minimal" })).output_config).toBeUndefined();
    expect(buildAnthropicRequest(req()).output_config).toBeUndefined();
    const unmapped = { ...model, caps: { ...model.caps, reasoning: true } };
    expect(
      buildAnthropicRequest(req({ model: unmapped, effort: "high" })).output_config,
    ).toBeUndefined();
    expect(buildAnthropicRequest(req({ effort: "high" })).thinking).toBeUndefined();
  });

  it("maps toolChoice none and stop sequences", () => {
    const payload = buildAnthropicRequest(req({ toolChoice: "none", stop: ["END"] }));
    expect(payload.tool_choice).toEqual({ type: "none" });
    expect(payload.stop_sequences).toEqual(["END"]);
  });

  it("places cache breakpoints on the last tool, last system block and last user message", () => {
    const payload = buildAnthropicRequest(req());
    expect(payload.tools?.[0]?.cache_control).toEqual({ type: "ephemeral" });
    expect(payload.system?.[0]?.cache_control).toBeUndefined();
    expect(payload.system?.[1]?.cache_control).toEqual({ type: "ephemeral" });
    const lastUser = payload.messages[2]?.content;
    expect(Array.isArray(lastUser) && lastUser[0]).toMatchObject({
      cache_control: { type: "ephemeral" },
    });
    const firstUser = payload.messages[0]?.content;
    expect(Array.isArray(firstUser) && "cache_control" in (firstUser[0] ?? {})).toBe(false);
  });

  it("never exceeds 4 cache breakpoints", () => {
    const payload = buildAnthropicRequest(
      req({
        system: [
          { text: "a", cacheHint: true },
          { text: "b", cacheHint: true },
          { text: "c", cacheHint: true },
          { text: "d" },
        ],
      }),
    );
    const json = JSON.stringify(payload);
    expect(json.match(/"cache_control"/g)?.length).toBe(4);
  });
});
