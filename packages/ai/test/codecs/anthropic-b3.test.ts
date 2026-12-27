import type { Message } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import {
  buildAnthropicRequest,
  encodeAnthropicHistory,
  parseAnthropicError,
  parseAnthropicStream,
} from "../../src/codecs/anthropic-messages.js";
import type { ModelInfo, NormalizedRequest, StreamEvent } from "../../src/types.js";

function model(reasoning: ModelInfo["caps"]["reasoning"], provider = "anthropic"): ModelInfo {
  return {
    id: "claude-x",
    name: "claude-x",
    provider,
    family: "anthropic-messages",
    contextWindow: 200_000,
    maxOutput: 64_000,
    caps: { tools: true, parallelTools: true, reasoning },
  };
}

function req(m: ModelInfo, over: Partial<NormalizedRequest> = {}): NormalizedRequest {
  return {
    model: m,
    system: [],
    messages: [{ id: "u", role: "user", content: [{ type: "text", text: "hi" }] }],
    tools: [],
    toolChoice: "auto",
    maxOutputTokens: 20_000,
    metadata: { sessionId: "s", agentId: "main", role: "main" },
    ...over,
  } as NormalizedRequest;
}

const mapping = (extra: Record<string, unknown> = {}) =>
  ({
    param: "output_config.effort",
    levels: { minimal: null, low: "low", medium: "medium", high: "high", max: "max" },
    default: "medium",
    canDisable: false,
    crossModelReplay: false,
    native: ["xhigh"],
    ...extra,
  }) as never;

async function* sse(...events: Array<[string, unknown]>): AsyncIterable<string> {
  for (const [name, data] of events) yield `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
}
async function drain(s: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const e of s) out.push(e);
  return out;
}

describe("anthropic thinking request", () => {
  it("sends no thinking config for default-adaptive models, only output_config.effort", () => {
    const p = buildAnthropicRequest(req(model(mapping()), { effort: "high" }));
    expect(p.thinking).toBeUndefined();
    expect(p.output_config).toEqual({ effort: "high" });
  });

  it("sends a native-only level such as xhigh", () => {
    const p = buildAnthropicRequest(req(model(mapping()), { effort: "xhigh" as never }));
    expect(p.output_config).toEqual({ effort: "xhigh" });
  });

  it("budget mode sends enabled thinking with a clamped budget and no temperature", () => {
    const p = buildAnthropicRequest(
      req(model(mapping({ thinking: "budget" })), { effort: "high", temperature: 0.2 }),
    );
    expect(p.thinking).toEqual({ type: "enabled", budget_tokens: 16_384 });
    expect(p.output_config).toBeUndefined();
    expect(p.temperature).toBeUndefined();

    const small = buildAnthropicRequest(
      req(model(mapping({ thinking: "budget" })), { effort: "max", maxOutputTokens: 4_000 }),
    );
    expect(small.thinking).toEqual({ type: "enabled", budget_tokens: 3_999 });
  });

  it("adaptive opt-in mode sends adaptive thinking next to the effort", () => {
    const p = buildAnthropicRequest(
      req(model(mapping({ thinking: "adaptive" })), { effort: "low" }),
    );
    expect(p.thinking).toEqual({ type: "adaptive" });
    expect(p.output_config).toEqual({ effort: "low" });
  });

  it("a forced tool choice rules thinking out", () => {
    const p = buildAnthropicRequest(
      req(model(mapping({ thinking: "budget" })), {
        effort: "high",
        toolChoice: { name: "t" },
        tools: [{ name: "t", description: "d", inputSchema: { type: "object" } }],
      }),
    );
    expect(p.thinking).toBeUndefined();
  });
});

describe("anthropic stop reasons", () => {
  const run = (stop: string) =>
    drain(
      parseAnthropicStream(
        sse(
          [
            "message_start",
            { type: "message_start", message: { id: "m", usage: { input_tokens: 1 } } },
          ],
          [
            "message_delta",
            { type: "message_delta", delta: { stop_reason: stop }, usage: { output_tokens: 1 } },
          ],
          ["message_stop", { type: "message_stop" }],
        ),
        { model: "claude-x" },
      ),
    );

  it("treats a full context window like max_tokens", async () => {
    const end = (await run("model_context_window_exceeded")).at(-1);
    expect(end?.type === "end" && end.stopReason).toBe("max_tokens");
  });

  it("maps an unknown stop reason to error, not end_turn", async () => {
    const end = (await run("some_future_reason")).at(-1);
    expect(end?.type === "end" && end.stopReason).toBe("error");
  });

  it("fails a schema enforcement failure and retries a server timeout", async () => {
    await expect(run("schema_enforcement_failed")).rejects.toMatchObject({ retryable: false });
    await expect(run("server_timeout")).rejects.toMatchObject({ retryable: true });
  });
});

describe("anthropic provenance and errors", () => {
  it("tags thinking blocks with the endpoint's provider and replays them only there", async () => {
    const events = await drain(
      parseAnthropicStream(
        sse(
          [
            "message_start",
            { type: "message_start", message: { id: "m", usage: { input_tokens: 1 } } },
          ],
          [
            "content_block_start",
            {
              type: "content_block_start",
              index: 0,
              content_block: { type: "thinking", thinking: "" },
            },
          ],
          [
            "content_block_delta",
            {
              type: "content_block_delta",
              index: 0,
              delta: { type: "thinking_delta", thinking: "hm" },
            },
          ],
          [
            "content_block_delta",
            {
              type: "content_block_delta",
              index: 0,
              delta: { type: "signature_delta", signature: "SIG" },
            },
          ],
          ["content_block_stop", { type: "content_block_stop", index: 0 }],
          [
            "message_delta",
            {
              type: "message_delta",
              delta: { stop_reason: "end_turn" },
              usage: { output_tokens: 1 },
            },
          ],
          ["message_stop", { type: "message_stop" }],
        ),
        { model: "claude-x", provider: "mycorp" },
      ),
    );
    const done = events.find((e) => e.type === "reasoning.done");
    expect(done?.type === "reasoning.done" && done.block.provider).toBe("mycorp");

    const block = done?.type === "reasoning.done" ? done.block : undefined;
    const history = [
      { id: "a", role: "assistant", content: [block, { type: "text", text: "ok" }] },
      { id: "u", role: "user", content: [{ type: "text", text: "next" }] },
    ] as unknown as Message[];
    const toMyCorp = encodeAnthropicHistory(history, model(mapping(), "mycorp"));
    expect(JSON.stringify(toMyCorp)).toContain('"thinking"');
    const toAnthropic = encodeAnthropicHistory(history, model(mapping(), "anthropic"));
    expect(JSON.stringify(toAnthropic)).not.toContain('"thinking"');
  });

  it("does not replay a Gemini-style opaque block with no provider as redacted_thinking", () => {
    const history = [
      {
        id: "a",
        role: "assistant",
        content: [
          { type: "reasoning", opaque: "GEMINI-SIG" },
          { type: "text", text: "ok" },
        ],
      },
      { id: "u", role: "user", content: [{ type: "text", text: "next" }] },
    ] as unknown as Message[];
    const wire = encodeAnthropicHistory(history, model(mapping()));
    expect(JSON.stringify(wire)).not.toContain("redacted_thinking");
  });

  it("names the provider in HTTP errors", () => {
    const e = parseAnthropicError(
      { status: 413, statusText: "Too Large" },
      '{"error":{"type":"request_too_large","message":"too big"}}',
    );
    expect(e.code).toBe("CONTEXT_OVERFLOW");
  });
});
