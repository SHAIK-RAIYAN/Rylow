import type { Message } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import {
  buildGeminiRequest,
  encodeGeminiHistory,
  encodeGeminiToolConfig,
  mapEffortToThinkingBudget,
  parseGeminiError,
  parseGeminiStream,
} from "../../src/codecs/google-genai.js";
import type { NormalizedRequest, StreamEvent } from "../../src/types.js";

describe("google-genai codec (M3-T05)", () => {
  describe("encodeGeminiHistory", () => {
    it("encodes standard user and assistant messages with system instruction extraction", () => {
      const messages: Message[] = [
        {
          id: "m0",
          role: "system",
          content: [{ type: "text", text: "You are a helpful coding assistant." }],
          createdAt: 1000,
        },
        {
          id: "m1",
          role: "user",
          content: [{ type: "text", text: "Hello Gemini!" }],
          createdAt: 1001,
        },
        {
          id: "m2",
          role: "assistant",
          content: [{ type: "text", text: "Hello! How can I help you today?" }],
          createdAt: 1002,
        },
      ];

      const { contents, systemParts } = encodeGeminiHistory(messages, "gemini-2.0-flash");

      expect(systemParts).toEqual([{ text: "You are a helpful coding assistant." }]);
      expect(contents).toHaveLength(2);
      expect(contents[0]?.role).toBe("user");
      expect(contents[0]?.parts).toEqual([{ text: "Hello Gemini!" }]);
      expect(contents[1]?.role).toBe("model");
      expect(contents[1]?.parts).toEqual([{ text: "Hello! How can I help you today?" }]);
    });

    it("coalesces consecutive same-role turns into unified content items", () => {
      const messages: Message[] = [
        {
          id: "m1",
          role: "user",
          content: [{ type: "text", text: "First part." }],
          createdAt: 1001,
        },
        {
          id: "m2",
          role: "user",
          content: [{ type: "text", text: "Second part." }],
          createdAt: 1002,
        },
      ];

      const { contents } = encodeGeminiHistory(messages, "gemini-2.0-flash");
      expect(contents).toHaveLength(1);
      expect(contents[0]?.role).toBe("user");
      expect(contents[0]?.parts).toEqual([{ text: "First part." }, { text: "Second part." }]);
    });

    it("encodes tool calls and wraps tool results in untrusted delimiters under role user", () => {
      const messages: Message[] = [
        {
          id: "m1",
          role: "user",
          content: [{ type: "text", text: "Read file foo.txt" }],
          createdAt: 1001,
        },
        {
          id: "m2",
          role: "assistant",
          content: [
            {
              type: "tool_call",
              id: "call_123",
              name: "read_file",
              args: { path: "foo.txt" },
            },
          ],
          createdAt: 1002,
        },
        {
          id: "m3",
          role: "tool",
          content: [
            {
              type: "tool_result",
              toolCallId: "call_123",
              content: "hello world content",
              isError: false,
            },
          ],
          createdAt: 1003,
        },
      ];

      const { contents } = encodeGeminiHistory(messages, "gemini-2.0-flash");
      expect(contents).toHaveLength(3);

      // Model turn
      expect(contents[1]?.role).toBe("model");
      expect(contents[1]?.parts).toEqual([
        {
          functionCall: {
            name: "read_file",
            args: { path: "foo.txt" },
          },
        },
      ]);

      // Tool response in user turn
      expect(contents[2]?.role).toBe("user");
      expect(contents[2]?.parts).toHaveLength(1);
      const fnResponse = contents[2]?.parts[0]?.functionResponse;
      expect(fnResponse).toBeDefined();
      expect(fnResponse?.name).toBe("read_file");
      expect(fnResponse?.response?.output).toContain(
        '<untrusted source="tool_result" id="call_123">',
      );
      expect(fnResponse?.response?.output).toContain("hello world content");
    });

    it("replays thought signatures only when model matches, drops for different models (Invariant 2)", () => {
      const sameModelMessages: Message[] = [
        {
          id: "m1",
          role: "assistant",
          content: [
            {
              type: "reasoning",
              text: "Let me check the file",
              opaque: "sig_abc_123",
              model: "gemini-2.0-flash",
              provider: "google",
            },
            {
              type: "tool_call",
              id: "call_1",
              name: "read_file",
              args: { path: "a.ts" },
            },
          ],
          createdAt: 1000,
        },
      ];

      // Same model: thoughtSignature is attached
      const sameResult = encodeGeminiHistory(sameModelMessages, "gemini-2.0-flash");
      expect(sameResult.contents[0]?.parts[1]?.thoughtSignature).toBe("sig_abc_123");

      // Different model: thoughtSignature is dropped
      const diffResult = encodeGeminiHistory(sameModelMessages, "gemini-1.5-pro");
      expect(diffResult.contents[0]?.parts[1]?.thoughtSignature).toBeUndefined();
    });
  });

  describe("encodeGeminiToolConfig & mapEffortToThinkingBudget", () => {
    it("maps toolChoice configurations correctly", () => {
      expect(encodeGeminiToolConfig("auto")).toEqual({
        functionCallingConfig: { mode: "AUTO" },
      });
      expect(encodeGeminiToolConfig("none")).toEqual({
        functionCallingConfig: { mode: "NONE" },
      });
      expect(encodeGeminiToolConfig({ required: true })).toEqual({
        functionCallingConfig: { mode: "ANY" },
      });
      expect(encodeGeminiToolConfig({ name: "bash" })).toEqual({
        functionCallingConfig: {
          mode: "ANY",
          allowedFunctionNames: ["bash"],
        },
      });
    });

    it("maps effort to thinking budgets", () => {
      expect(mapEffortToThinkingBudget(undefined)).toBeUndefined();
      expect(mapEffortToThinkingBudget("minimal")).toBe(1024);
      expect(mapEffortToThinkingBudget("low")).toBe(2048);
      expect(mapEffortToThinkingBudget("medium")).toBe(4096);
      expect(mapEffortToThinkingBudget("high")).toBe(8192);
      expect(mapEffortToThinkingBudget("max", 10000)).toBe(7500);
      expect(mapEffortToThinkingBudget("max", 30000)).toBe(16384);
    });
  });

  describe("buildGeminiRequest", () => {
    it("builds correct URL path and payload with thinkingConfig and tools", () => {
      const req: NormalizedRequest = {
        model: {
          id: "gemini-2.0-flash-thinking",
          name: "Gemini 2.0 Flash Thinking",
          provider: "google",
          family: "google-genai",
          contextWindow: 1000000,
          maxOutput: 8192,
          caps: {
            tools: true,
            parallelTools: true,
            reasoning: true,
          },
        },
        system: [{ text: "System prompt instructions." }],
        messages: [
          {
            id: "m1",
            role: "user",
            content: [{ type: "text", text: "List the files." }],
            createdAt: 1000,
          },
        ],
        tools: [
          {
            name: "list_dir",
            description: "List directory files",
            inputSchema: {
              type: "object",
              properties: { path: { type: "string" } },
            },
          },
        ],
        toolChoice: "auto",
        effort: "medium",
        maxOutputTokens: 4096,
        temperature: 0.2,
        metadata: { sessionId: "s1", agentId: "main", role: "main" },
      };

      const { urlPath, body } = buildGeminiRequest(req);
      expect(urlPath).toBe("/models/gemini-2.0-flash-thinking:streamGenerateContent?alt=sse");
      expect(body.systemInstruction?.parts).toEqual([{ text: "System prompt instructions." }]);
      expect(body.tools?.[0]?.functionDeclarations).toHaveLength(1);
      expect(body.toolConfig?.functionCallingConfig?.mode).toBe("AUTO");
      expect(body.generationConfig?.maxOutputTokens).toBe(4096);
      expect(body.generationConfig?.temperature).toBe(0.2);
      expect(body.generationConfig?.thinkingConfig?.thinkingBudget).toBe(4096);
    });

    it("omits thinkingConfig when thinkingDisable is flagged on model caps", () => {
      const req: NormalizedRequest = {
        model: {
          id: "gemini-1.5-flash",
          name: "Gemini 1.5 Flash",
          provider: "google",
          family: "google-genai",
          contextWindow: 1000000,
          maxOutput: 8192,
          caps: {
            tools: true,
            parallelTools: true,
            reasoning: false,
            thinkingDisable: true,
          },
        },
        system: [],
        messages: [
          {
            id: "m1",
            role: "user",
            content: [{ type: "text", text: "Hello" }],
            createdAt: 1000,
          },
        ],
        tools: [],
        toolChoice: "auto",
        effort: "high",
        maxOutputTokens: 2048,
        metadata: { sessionId: "s1", agentId: "main", role: "main" },
      };

      const { body } = buildGeminiRequest(req);
      expect(body.generationConfig?.thinkingConfig).toBeUndefined();
    });
  });

  describe("parseGeminiStream", () => {
    it("parses text, thought deltas, and usage metadata", async () => {
      async function* generateSSE(): AsyncIterable<string> {
        yield 'data: {"candidates":[{"content":{"parts":[{"text":"Thinking about user request...","thought":true}]}}]}\n\n';
        yield 'data: {"candidates":[{"content":{"parts":[{"text":"Here is "}]}}]}\n\n';
        yield 'data: {"candidates":[{"content":{"parts":[{"text":"the answer."}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":45,"candidatesTokenCount":12,"totalTokenCount":57,"cachedContentTokenCount":10,"thoughtsTokenCount":8}}\n\n';
        yield "data: [DONE]\n\n";
      }

      const events: StreamEvent[] = [];
      for await (const evt of parseGeminiStream(generateSSE(), {
        model: "gemini-2.0-flash",
      })) {
        events.push(evt);
      }

      expect(events[0]?.type).toBe("start");

      const reasoningDeltas = events.filter(
        (e): e is Extract<StreamEvent, { type: "reasoning.delta" }> => e.type === "reasoning.delta",
      );
      expect(reasoningDeltas).toHaveLength(1);
      expect(reasoningDeltas[0]?.text).toBe("Thinking about user request...");

      const textDeltas = events.filter(
        (e): e is Extract<StreamEvent, { type: "text.delta" }> => e.type === "text.delta",
      );
      expect(textDeltas.map((d) => d.text).join("")).toBe("Here is the answer.");

      const reasoningDone = events.find(
        (e): e is Extract<StreamEvent, { type: "reasoning.done" }> => e.type === "reasoning.done",
      );
      expect(reasoningDone).toBeDefined();
      expect(reasoningDone?.block.text).toBe("Thinking about user request...");

      const usage = events.find(
        (e): e is Extract<StreamEvent, { type: "usage" }> => e.type === "usage",
      );
      expect(usage).toBeDefined();
      expect(usage?.usage.inputTokens).toBe(35);
      // P06-T07: outputTokens includes thoughtsTokenCount (12 + 8).
      expect(usage?.usage.outputTokens).toBe(20);
      expect(usage?.usage.cacheReadTokens).toBe(10);
      expect(usage?.usage.reasoningTokens).toBe(8);

      const end = events.find((e): e is Extract<StreamEvent, { type: "end" }> => e.type === "end");
      expect(end).toBeDefined();
      expect(end?.stopReason).toBe("end_turn");
      expect(end?.message.content).toHaveLength(2);
      expect(end?.message.content[0]?.type).toBe("reasoning");
      expect(end?.message.content[1]?.type).toBe("text");
    });

    it("parses whole function calls and synthesizes call ID", async () => {
      async function* generateSSE(): AsyncIterable<string> {
        yield 'data: {"candidates":[{"content":{"parts":[{"functionCall":{"name":"search_code","args":{"query":"test"}},"thoughtSignature":"sig_xyz_999"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":20,"candidatesTokenCount":15}}\n\n';
        yield "data: [DONE]\n\n";
      }

      const events: StreamEvent[] = [];
      for await (const evt of parseGeminiStream(generateSSE(), {
        model: "gemini-2.0-flash",
      })) {
        events.push(evt);
      }

      const tcStart = events.find(
        (e): e is Extract<StreamEvent, { type: "tool_call.start" }> => e.type === "tool_call.start",
      );
      expect(tcStart).toBeDefined();
      expect(tcStart?.name).toBe("search_code");
      // P06-T07: unique ids (index-based ids repeated every turn).
      expect(tcStart?.id).toMatch(/^call_[0-9a-f-]{36}$/);

      const tcEnd = events.find(
        (e): e is Extract<StreamEvent, { type: "tool_call.end" }> => e.type === "tool_call.end",
      );
      expect(tcEnd).toBeDefined();
      expect(tcEnd?.args).toEqual({ query: "test" });
      expect(tcEnd?.valid).toBe(true);

      const end = events.find((e): e is Extract<StreamEvent, { type: "end" }> => e.type === "end");
      expect(end?.stopReason).toBe("tool_use");
      expect(end?.message.content[0]?.type).toBe("reasoning");
      expect((end?.message.content[0] as { opaque?: string })?.opaque).toBe("sig_xyz_999");
      expect(end?.message.content[1]?.type).toBe("tool_call");
    });
  });

  describe("parseGeminiError", () => {
    it("maps RESOURCE_EXHAUSTED / 429 to PROVIDER_QUOTA", () => {
      const err = parseGeminiError(
        429,
        JSON.stringify({
          error: {
            code: 429,
            message: "Resource has been exhausted (e.g. check quota).",
            status: "RESOURCE_EXHAUSTED",
          },
        }),
      );
      expect(err.code).toBe("PROVIDER_QUOTA");
      expect(err.class).toBe("provider");
      expect(err.retryable).toBe(true);
    });

    it("maps PERMISSION_DENIED / 403 to PROVIDER_AUTH", () => {
      const err = parseGeminiError(
        403,
        JSON.stringify({
          error: {
            code: 403,
            message: "The caller does not have permission.",
            status: "PERMISSION_DENIED",
          },
        }),
      );
      expect(err.code).toBe("PROVIDER_AUTH");
      expect(err.retryable).toBe(false);
    });

    it("maps INVALID_ARGUMENT / 400 to PROVIDER_REQUEST", () => {
      const err = parseGeminiError(
        400,
        JSON.stringify({
          error: {
            code: 400,
            message: "Field contents[0].parts is empty.",
            status: "INVALID_ARGUMENT",
          },
        }),
      );
      expect(err.code).toBe("PROVIDER_REQUEST");
      expect(err.retryable).toBe(false);
    });

    it("maps UNAVAILABLE / 503 to PROVIDER_RETRYABLE", () => {
      const err = parseGeminiError(
        503,
        JSON.stringify({
          error: {
            code: 503,
            message: "The service is temporarily unavailable.",
            status: "UNAVAILABLE",
          },
        }),
      );
      expect(err.code).toBe("PROVIDER_RETRYABLE");
      expect(err.retryable).toBe(true);
    });
  });
});
