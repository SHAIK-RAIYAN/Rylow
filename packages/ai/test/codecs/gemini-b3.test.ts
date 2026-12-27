import type { Message } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import {
  buildGeminiRequest,
  encodeGeminiHistory,
  parseGeminiError,
  parseGeminiStream,
} from "../../src/codecs/google-genai.js";
import type { ModelInfo, NormalizedRequest, StreamEvent } from "../../src/types.js";

async function* chunks(...parts: unknown[]): AsyncIterable<string> {
  for (const p of parts) yield `data: ${JSON.stringify(p)}\n\n`;
}
async function drain(stream: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const e of stream) events.push(e);
  return events;
}

function model(over: Partial<ModelInfo["caps"]> = {}): ModelInfo {
  return {
    id: "gemini-x",
    name: "gemini-x",
    provider: "google",
    family: "google-genai",
    contextWindow: 1_000_000,
    maxOutput: 8_000,
    caps: { tools: true, parallelTools: true, reasoning: false, ...over },
  };
}
function req(m: ModelInfo, effort?: NormalizedRequest["effort"]): NormalizedRequest {
  return {
    model: m,
    system: [],
    messages: [{ id: "u", role: "user", content: [{ type: "text", text: "hi" }] }],
    tools: [],
    toolChoice: "none",
    maxOutputTokens: 4_000,
    effort,
    metadata: { sessionId: "s", agentId: "main", role: "main" },
  } as NormalizedRequest;
}

describe("gemini request side", () => {
  it("asks for thought summaries and sets no default budget on a thinking model", () => {
    const cfg = buildGeminiRequest(req(model({ reasoning: true }))).body.generationConfig;
    expect(cfg?.thinkingConfig).toEqual({ includeThoughts: true });
  });

  it("sends no thinkingConfig to a non-thinking model even when an effort is set", () => {
    const cfg = buildGeminiRequest(req(model(), "high")).body.generationConfig;
    expect(cfg?.thinkingConfig).toBeUndefined();
  });
});

describe("gemini history replay", () => {
  const history = (block: Record<string, unknown>): Message[] =>
    [
      { id: "u", role: "user", content: [{ type: "text", text: "go" }] },
      {
        id: "a",
        role: "assistant",
        content: [block, { type: "tool_call", id: "call_x", name: "f", args: {} }],
      },
    ] as unknown as Message[];

  it("does not replay another model's reasoning text or signature", () => {
    const { contents } = encodeGeminiHistory(
      history({
        type: "reasoning",
        text: "claude thoughts",
        opaque: "SIG",
        provider: "anthropic",
        model: "claude-x",
      }),
      "gemini-x",
    );
    const parts = contents.flatMap((c) => c.parts);
    expect(parts.some((p) => p.thought)).toBe(false);
    expect(parts.some((p) => p.thoughtSignature)).toBe(false);
  });

  it("replays its own reasoning with the signature", () => {
    const { contents } = encodeGeminiHistory(
      history({
        type: "reasoning",
        text: "mine",
        opaque: "SIG",
        provider: "google",
        model: "gemini-x",
      }),
      "gemini-x",
    );
    const parts = contents.flatMap((c) => c.parts);
    expect(parts.some((p) => p.thought === true)).toBe(true);
    expect(parts.find((p) => p.functionCall)?.thoughtSignature).toBe("SIG");
  });

  it("sends back call ids Gemini issued, never ones Rylow minted", () => {
    const msgs = [
      { id: "u", role: "user", content: [{ type: "text", text: "go" }] },
      {
        id: "a",
        role: "assistant",
        content: [
          { type: "tool_call", id: "fc-9", name: "f", args: {} },
          { type: "tool_call", id: "call_abc", name: "g", args: {} },
        ],
      },
      {
        id: "t",
        role: "tool",
        content: [
          { type: "tool_result", toolCallId: "fc-9", name: "f", ok: true, content: "r" },
          { type: "tool_result", toolCallId: "call_abc", name: "g", ok: true, content: "r" },
        ],
      },
    ] as unknown as Message[];
    const parts = encodeGeminiHistory(msgs, "gemini-x").contents.flatMap((c) => c.parts);
    const calls = parts.filter((p) => p.functionCall).map((p) => p.functionCall?.id);
    expect(calls).toEqual(["fc-9", undefined]);
    const resps = parts.filter((p) => p.functionResponse).map((p) => p.functionResponse?.id);
    expect(resps).toEqual(["fc-9", undefined]);
  });
});

describe("gemini stream fixes", () => {
  it("tags reasoning blocks with provider and model", async () => {
    const events = await drain(
      parseGeminiStream(
        chunks({
          candidates: [
            {
              content: {
                parts: [{ text: "hm", thought: true, thoughtSignature: "S" }, { text: "ok" }],
              },
              finishReason: "STOP",
            },
          ],
        }),
        { model: "gemini-x" },
      ),
    );
    const done = events.find((e) => e.type === "reasoning.done");
    expect(done?.type === "reasoning.done" && done.block.provider).toBe("google");
    expect(done?.type === "reasoning.done" && done.block.model).toBe("gemini-x");
  });

  it("reports usage even when the turn ends blocked", async () => {
    const seen: string[] = [];
    try {
      for await (const e of parseGeminiStream(
        chunks({
          candidates: [{ content: { parts: [] }, finishReason: "SAFETY" }],
          usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 0 },
        }),
        { model: "g" },
      )) {
        seen.push(e.type);
      }
    } catch {
      seen.push("threw");
    }
    expect(seen).toContain("usage");
    expect(seen.at(-1)).toBe("threw");
  });
});

describe("gemini error parsing", () => {
  it("maps an invalid key to auth", () => {
    const body = JSON.stringify({
      error: {
        code: 400,
        status: "INVALID_ARGUMENT",
        message: "API key not valid. Please pass a valid API key.",
        details: [{ reason: "API_KEY_INVALID" }],
      },
    });
    expect(parseGeminiError(400, body).code).toBe("PROVIDER_AUTH");
  });

  it("maps an over-long prompt to context overflow", () => {
    const body = JSON.stringify({
      error: {
        code: 400,
        status: "INVALID_ARGUMENT",
        message:
          "The input token count (2000000) exceeds the maximum number of tokens allowed (1048576).",
      },
    });
    expect(parseGeminiError(400, body).code).toBe("CONTEXT_OVERFLOW");
  });
});

describe("gemini thought signatures per call", () => {
  it("keeps each call's own signature and replays them on the right parts", async () => {
    const events = await drain(
      parseGeminiStream(
        chunks({
          candidates: [
            {
              content: {
                parts: [
                  { functionCall: { name: "a", args: {} }, thoughtSignature: "SIG-A" },
                  { functionCall: { name: "b", args: {} } },
                  { functionCall: { name: "c", args: {} }, thoughtSignature: "SIG-C" },
                ],
              },
              finishReason: "STOP",
            },
          ],
        }),
        { model: "gemini-3-x" },
      ),
    );
    const end = events.at(-1);
    const blocks = end?.type === "end" ? end.message.content : [];
    const calls = blocks.filter((b) => b.type === "tool_call");
    expect(calls.map((c) => (c.type === "tool_call" ? c.signature : "?"))).toEqual([
      "SIG-A",
      undefined,
      "SIG-C",
    ]);

    const wire = encodeGeminiHistory(
      [
        { id: "u", role: "user", content: [{ type: "text", text: "go" }] },
        { id: "a", role: "assistant", content: blocks },
      ] as unknown as Message[],
      "gemini-3-x",
    );
    const sigs = wire.contents
      .flatMap((c) => c.parts)
      .filter((p) => p.functionCall)
      .map((p) => p.thoughtSignature);
    expect(sigs).toEqual(["SIG-A", undefined, "SIG-C"]);
  });

  it("uses the documented placeholder for a call another model made, Gemini 3+ only", () => {
    const history = [
      { id: "u", role: "user", content: [{ type: "text", text: "go" }] },
      {
        id: "a",
        role: "assistant",
        content: [
          { type: "tool_call", id: "call_1", name: "f", args: {} },
          { type: "tool_call", id: "call_2", name: "g", args: {} },
        ],
      },
    ] as unknown as Message[];
    const three = encodeGeminiHistory(history, "gemini-3.8-flash").contents.flatMap((c) => c.parts);
    expect(three.filter((p) => p.functionCall).map((p) => p.thoughtSignature)).toEqual([
      "skip_thought_signature_validator",
      undefined,
    ]);
    const older = encodeGeminiHistory(history, "gemini-2.5-flash").contents.flatMap((c) => c.parts);
    expect(older.some((p) => p.thoughtSignature)).toBe(false);
  });
});
