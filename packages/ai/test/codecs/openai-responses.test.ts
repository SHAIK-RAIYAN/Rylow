import { describe, expect, it } from "vitest";
import {
  buildOpenAIResponsesRequest,
  decodeResponsesHistory,
  encodeResponsesHistory,
  encodeResponsesToolChoice,
  parseOpenAIResponsesError,
  parseOpenAIResponsesStream,
  unpackReasoningOpaque,
} from "../../src/codecs/openai-responses.js";
import type { ModelInfo, NormalizedRequest, StreamEvent } from "../../src/types.js";

describe("openai-responses codec (M3-T01)", () => {
  const currentModel: ModelInfo = {
    id: "gpt-4o",
    name: "GPT-4o",
    provider: "openai",
    family: "openai-responses",
    contextWindow: 128000,
    maxOutput: 4096,
    caps: {
      tools: true,
      parallelTools: true,
      reasoning: true,
    },
  };

  describe("History Encoding & Invariants", () => {
    it("round-trips user, assistant, and tool messages between canonical and Responses wire items", () => {
      const canonicalMessages = [
        {
          id: "evt_sys",
          role: "system" as const,
          content: [{ type: "text" as const, text: "You are Rylow." }],
        },
        {
          id: "evt_u1",
          role: "user" as const,
          content: [{ type: "text" as const, text: "Check disk usage" }],
        },
        {
          id: "evt_a1",
          role: "assistant" as const,
          content: [
            { type: "text" as const, text: "Running disk check." },
            {
              type: "tool_call" as const,
              id: "call_df1",
              name: "shell",
              args: { command: "df -h" },
            },
          ],
        },
        {
          id: "evt_t1",
          role: "tool" as const,
          content: [
            {
              type: "tool_result" as const,
              toolCallId: "call_df1",
              name: "shell",
              ok: true,
              content: "Filesystem Size Used Avail",
            },
          ],
        },
      ];

      const wire = encodeResponsesHistory(canonicalMessages, currentModel);
      expect(wire).toHaveLength(5);
      expect(wire[0]?.type).toBe("message");
      expect(wire[1]?.type).toBe("message");
      expect(wire[2]?.type).toBe("message");
      expect(wire[3]?.type).toBe("function_call");
      expect(wire[4]?.type).toBe("function_call_output");

      // Verify tool call
      if (wire[3]?.type === "function_call") {
        expect(wire[3].call_id).toBe("call_df1");
        expect(wire[3].name).toBe("shell");
      }

      // Encode with tool message included
      const withToolResult = encodeResponsesHistory(canonicalMessages, currentModel);
      expect(withToolResult.some((i) => i.type === "function_call_output")).toBe(true);
      const toolOut = withToolResult.find((i) => i.type === "function_call_output");
      if (toolOut?.type === "function_call_output") {
        expect(toolOut.call_id).toBe("call_df1");
        expect(toolOut.output).toContain('<untrusted source="tool_result" id="call_df1">');
      }

      const decoded = decodeResponsesHistory(withToolResult, {
        provider: "openai",
        model: "gpt-4o",
      });
      expect(decoded.length).toBeGreaterThanOrEqual(4);
      expect(decoded[0]?.role).toBe("system");
      expect(decoded[1]?.role).toBe("user");
      expect(decoded.some((m) => m.role === "tool")).toBe(true);
    });

    it("replays encrypted reasoning ONLY for the same model and drops foreign reasoning (Invariant 2)", () => {
      const messages = [
        {
          id: "evt_a1",
          role: "assistant" as const,
          content: [
            {
              type: "reasoning" as const,
              text: "Step 1 reasoning summary",
              opaque: "enc_blob_same_model_123",
              provider: "openai",
              model: "gpt-4o",
              family: "openai-responses" as const,
              kind: "openai-encrypted" as const,
            },
            {
              type: "text" as const,
              text: "Same model answer",
            },
          ],
        },
        {
          id: "evt_a2",
          role: "assistant" as const,
          content: [
            {
              type: "reasoning" as const,
              text: "Foreign reasoning from o3",
              opaque: "enc_blob_foreign_model_456",
              provider: "openai",
              model: "o3-mini",
              family: "openai-responses" as const,
              kind: "openai-encrypted" as const,
            },
            {
              type: "text" as const,
              text: "Foreign model answer",
            },
          ],
        },
      ];

      const wire = encodeResponsesHistory(messages, currentModel);

      // Same model encrypted reasoning must be present
      const sameModelReasoning = wire.find(
        (i) => i.type === "reasoning" && i.encrypted_content === "enc_blob_same_model_123",
      );
      expect(sameModelReasoning).toBeDefined();

      // Foreign model encrypted reasoning must be DROPPED
      const foreignReasoning = wire.find(
        (i) => i.type === "reasoning" && i.encrypted_content === "enc_blob_foreign_model_456",
      );
      expect(foreignReasoning).toBeUndefined();
    });

    it("replays xAI encrypted reasoning when provider is xai and model matches", () => {
      const xaiModel: ModelInfo = {
        id: "grok-4.7",
        name: "Grok 4.7",
        provider: "xai",
        family: "openai-responses",
        contextWindow: 131072,
        maxOutput: 8192,
        caps: {
          tools: true,
          parallelTools: true,
          reasoning: true,
        },
      };

      const messages = [
        {
          id: "evt_a1",
          role: "assistant" as const,
          content: [
            {
              type: "reasoning" as const,
              text: "Grok thinking steps",
              opaque: "xai_enc_blob_789",
              provider: "xai",
              model: "grok-4.7",
              family: "openai-responses" as const,
              kind: "xai-encrypted" as const,
            },
            {
              type: "text" as const,
              text: "Grok response text",
            },
          ],
        },
      ];

      const wire = encodeResponsesHistory(messages, xaiModel);
      const reasoningItem = wire.find((i) => i.type === "reasoning");
      expect(reasoningItem).toBeDefined();
      if (reasoningItem?.type === "reasoning") {
        expect(reasoningItem.encrypted_content).toBe("xai_enc_blob_789");
        // P06-T06: summary is an array of summary_text parts.
        expect(reasoningItem.summary).toEqual([
          { type: "summary_text", text: "Grok thinking steps" },
        ]);
      }
    });

    it("replays compaction_item only for the same model", () => {
      const messages = [
        {
          id: "evt_a1",
          role: "assistant" as const,
          content: [
            {
              type: "compaction_item" as const,
              provider: "openai",
              model: "gpt-4o",
              opaque: "compact_payload_abc",
            },
            {
              type: "compaction_item" as const,
              provider: "openai",
              model: "other-model",
              opaque: "compact_payload_xyz",
            },
          ],
        },
      ];

      const wire = encodeResponsesHistory(messages, currentModel);
      // P06-T06: the wire item is the documented { type: "compaction", encrypted_content }.
      const compactionItems = wire.filter((i) => i.type === "compaction");
      expect(compactionItems).toHaveLength(1);
      if (compactionItems[0]?.type === "compaction") {
        expect(compactionItems[0].encrypted_content).toBe("compact_payload_abc");
      }
    });
  });

  describe("Request Building & Quirks", () => {
    it("builds stateless request with store: false and reasoning include parameter", () => {
      const req: NormalizedRequest = {
        model: currentModel,
        system: [{ text: "You are Rylow System Prompt" }],
        messages: [
          {
            id: "msg_1",
            role: "user",
            content: [{ type: "text", text: "Hello" }],
          },
        ],
        tools: [
          {
            name: "read_file",
            description: "Read a file",
            inputSchema: { type: "object", properties: { path: { type: "string" } } },
            strict: true,
          },
        ],
        toolChoice: "auto",
        effort: "high",
        maxOutputTokens: 2048,
        temperature: 0.7,
        metadata: {
          sessionId: "sess_1",
          agentId: "main",
          role: "main",
        },
      };

      // P06-T06: effort is sent only for catalog-mapped levels.
      req.model = {
        ...req.model,
        caps: {
          ...req.model.caps,
          reasoning: {
            param: "reasoning.effort",
            levels: { minimal: "minimal", low: "low", medium: "medium", high: "high", max: null },
            canDisable: false,
            crossModelReplay: false,
          },
        },
      };
      const payload = buildOpenAIResponsesRequest(req);
      expect(payload.model).toBe("gpt-4o");
      expect(payload.store).toBe(false); // Stateless / zero-retention (F4)
      expect(payload.stream).toBe(true);
      expect(payload.include).toEqual(["reasoning.encrypted_content"]);
      expect(payload.reasoning?.effort).toBe("high");
      expect(payload.reasoning?.summary).toBe("auto");
      expect(payload.tools).toHaveLength(1);
      expect(payload.tools?.[0]?.strict).toBe(true);
      expect(payload.tool_choice).toBe("auto");
      expect(payload.max_output_tokens).toBe(2048);
      expect(payload.temperature).toBe(0.7);

      // Verify system message is at index 0 of input
      expect(payload.input[0]?.type).toBe("message");
      if (payload.input[0]?.type === "message") {
        expect(payload.input[0].role).toBe("system");
        expect(payload.input[0].content).toBe("You are Rylow System Prompt");
      }
    });

    it("strips parameters according to quirks (xAI F3: stripParams)", () => {
      const req: NormalizedRequest = {
        model: currentModel,
        system: [],
        messages: [{ id: "m1", role: "user", content: [{ type: "text", text: "Hi" }] }],
        tools: [],
        toolChoice: "auto",
        maxOutputTokens: 1024,
        temperature: 0.5,
        topP: 0.9,
        metadata: { sessionId: "s1", agentId: "main", role: "main" },
      };

      const payload = buildOpenAIResponsesRequest(req, {
        stripParams: ["temperature", "top_p"],
      });

      expect(payload.temperature).toBeUndefined();
      expect(payload.top_p).toBeUndefined();
    });

    it("encodes various tool choices correctly", () => {
      expect(encodeResponsesToolChoice("auto")).toBe("auto");
      expect(encodeResponsesToolChoice("none")).toBe("none");
      expect(encodeResponsesToolChoice({ required: true })).toBe("required");
      expect(encodeResponsesToolChoice({ name: "my_tool" })).toEqual({
        type: "function",
        name: "my_tool",
      });
    });
  });

  describe("Stream Parsing & Delta Assembly", () => {
    it("parses streaming text, reasoning deltas, tool calls, and usage in Responses API format", async () => {
      const sseChunks = [
        'event: response.output_item.added\ndata: {"output_index": 0, "item": {"id": "msg_01", "type": "message", "role": "assistant"}}\n\n',
        'event: response.output_text.delta\ndata: {"output_index": 0, "delta": "I will examine "}\n\n',
        'event: response.output_text.delta\ndata: {"output_index": 0, "delta": "the repository."}\n\n',
        'event: response.output_item.added\ndata: {"output_index": 1, "item": {"id": "reason_01", "type": "reasoning"}}\n\n',
        'event: response.reasoning_summary_text.delta\ndata: {"output_index": 1, "delta": "Checking directory structure"}\n\n',
        'event: response.output_item.done\ndata: {"output_index": 1, "item": {"id": "reason_01", "type": "reasoning", "encrypted_content": "enc_secret_token", "summary": "Checking directory structure"}}\n\n',
        'event: response.output_item.added\ndata: {"output_index": 2, "item": {"id": "call_01", "type": "function_call", "call_id": "call_git1", "name": "git_status", "arguments": ""}}\n\n',
        'event: response.function_call_arguments.delta\ndata: {"output_index": 2, "delta": "{\\"path\\": "}\n\n',
        'event: response.function_call_arguments.delta\ndata: {"output_index": 2, "delta": "\\"src\\"}"}\n\n',
        'event: response.output_item.done\ndata: {"output_index": 2, "item": {"id": "call_01", "type": "function_call", "call_id": "call_git1", "name": "git_status", "arguments": "{\\"path\\": \\"src\\"}"}}\n\n',
        'event: response.completed\ndata: {"response": {"id": "resp_999", "status": "completed", "usage": {"input_tokens": 100, "output_tokens": 50, "input_tokens_details": {"cached_tokens": 20}, "output_tokens_details": {"reasoning_tokens": 15}}}}\n\n',
        "data: [DONE]\n\n",
      ];

      async function* generateChunks() {
        for (const chunk of sseChunks) {
          yield chunk;
        }
      }

      const events: StreamEvent[] = [];
      for await (const event of parseOpenAIResponsesStream(generateChunks(), {
        model: "gpt-4o",
      })) {
        events.push(event);
      }

      // 1. Verify start event
      expect(events[0]?.type).toBe("start");

      // 2. Verify text deltas
      const textDeltas = events.filter(
        (e): e is Extract<StreamEvent, { type: "text.delta" }> => e.type === "text.delta",
      );
      expect(textDeltas).toHaveLength(2);
      expect(textDeltas[0]?.text).toBe("I will examine ");
      expect(textDeltas[1]?.text).toBe("the repository.");

      // 3. Verify reasoning delta and done
      const reasoningDeltas = events.filter(
        (e): e is Extract<StreamEvent, { type: "reasoning.delta" }> => e.type === "reasoning.delta",
      );
      expect(reasoningDeltas).toHaveLength(1);
      expect(reasoningDeltas[0]?.text).toBe("Checking directory structure");

      const reasoningDone = events.find(
        (e): e is Extract<StreamEvent, { type: "reasoning.done" }> => e.type === "reasoning.done",
      );
      expect(reasoningDone).toBeDefined();
      // P06-T06: opaque carries the item id with the encrypted content.
      expect(unpackReasoningOpaque(reasoningDone?.block.opaque ?? "")).toEqual({
        id: "reason_01",
        encrypted: "enc_secret_token",
      });
      expect(reasoningDone?.block.text).toBe("Checking directory structure");
      expect(reasoningDone?.block.provider).toBe("openai");

      // 4. Verify tool call start, args delta, and end
      const toolStart = events.find(
        (e): e is Extract<StreamEvent, { type: "tool_call.start" }> => e.type === "tool_call.start",
      );
      expect(toolStart).toBeDefined();
      expect(toolStart?.id).toBe("call_git1");
      expect(toolStart?.name).toBe("git_status");

      const toolEnd = events.find(
        (e): e is Extract<StreamEvent, { type: "tool_call.end" }> => e.type === "tool_call.end",
      );
      expect(toolEnd).toBeDefined();
      expect(toolEnd?.valid).toBe(true);
      expect(toolEnd?.args).toEqual({ path: "src" });

      // 5. Verify usage
      const usageEvent = events.find(
        (e): e is Extract<StreamEvent, { type: "usage" }> => e.type === "usage",
      );
      expect(usageEvent).toBeDefined();
      expect(usageEvent?.usage.inputTokens).toBe(100);
      expect(usageEvent?.usage.outputTokens).toBe(50);
      expect(usageEvent?.usage.cacheReadTokens).toBe(20);
      expect(usageEvent?.usage.reasoningTokens).toBe(15);

      // 6. Verify end event and stopReason
      const endEvent = events.find(
        (e): e is Extract<StreamEvent, { type: "end" }> => e.type === "end",
      );
      expect(endEvent).toBeDefined();
      expect(endEvent?.stopReason).toBe("tool_use");
      expect(endEvent?.message.role).toBe("assistant");
      expect(endEvent?.message.content.some((b) => b.type === "text")).toBe(true);
      expect(endEvent?.message.content.some((b) => b.type === "tool_call")).toBe(true);
    });

    it("parses xAI reasoning delta (response.reasoning_text.delta) and sets xai-encrypted kind", async () => {
      const sseChunks = [
        'event: response.output_item.added\ndata: {"output_index": 0, "item": {"id": "r1", "type": "reasoning"}}\n\n',
        'event: response.reasoning_text.delta\ndata: {"output_index": 0, "delta": "Grok thinking..."}\n\n',
        'event: response.output_item.done\ndata: {"output_index": 0, "item": {"id": "r1", "type": "reasoning", "encrypted_content": "xai_blob_123", "summary": "Grok thinking..."}}\n\n',
        'event: response.completed\ndata: {"response": {"id": "resp_xai", "status": "completed"}}\n\n',
      ];

      async function* generateChunks() {
        for (const chunk of sseChunks) yield chunk;
      }

      const events: StreamEvent[] = [];
      for await (const event of parseOpenAIResponsesStream(generateChunks(), {
        model: "grok-4.7",
        provider: "xai",
      })) {
        events.push(event);
      }

      const reasoningDone = events.find(
        (e): e is Extract<StreamEvent, { type: "reasoning.done" }> => e.type === "reasoning.done",
      );
      expect(reasoningDone).toBeDefined();
      expect(reasoningDone?.block.provider).toBe("xai");
      expect(unpackReasoningOpaque(reasoningDone?.block.opaque ?? "").encrypted).toBe(
        "xai_blob_123",
      );
    });

    it("repairs malformed JSON in tool call arguments", async () => {
      const sseChunks = [
        'event: response.output_item.added\ndata: {"output_index": 0, "item": {"id": "c1", "type": "function_call", "call_id": "call_bad", "name": "test_tool"}}\n\n',
        // Unclosed brace and trailing comma
        'event: response.output_item.done\ndata: {"output_index": 0, "item": {"id": "c1", "type": "function_call", "call_id": "call_bad", "name": "test_tool", "arguments": "{\\"key\\": \\"val\\","}}\n\n',
        'event: response.completed\ndata: {"response": {"status": "completed"}}\n\n',
      ];

      async function* generateChunks() {
        for (const chunk of sseChunks) yield chunk;
      }

      const events: StreamEvent[] = [];
      for await (const event of parseOpenAIResponsesStream(generateChunks(), {
        model: "gpt-4o",
      })) {
        events.push(event);
      }

      const toolEnd = events.find(
        (e): e is Extract<StreamEvent, { type: "tool_call.end" }> => e.type === "tool_call.end",
      );
      expect(toolEnd).toBeDefined();
      expect(toolEnd?.valid).toBe(true);
      expect(toolEnd?.args).toEqual({ key: "val" });
    });
  });

  describe("Error Handling", () => {
    it("throws a retryable error on a response.failed event in the stream", async () => {
      // Mid-stream errors must reject the stream (P06-T01); an error event was silently dropped.
      const sseChunks = [
        'event: response.failed\ndata: {"response": {"error": {"code": "rate_limit_exceeded", "message": "Rate limit exceeded"}}}\n\n',
      ];

      async function* generateChunks() {
        for (const chunk of sseChunks) yield chunk;
      }

      const run = async () => {
        for await (const _ of parseOpenAIResponsesStream(generateChunks(), { model: "gpt-4o" })) {
          // drain
        }
      };
      await expect(run()).rejects.toMatchObject({ code: "PROVIDER_RETRYABLE", retryable: true });
    });

    it("parses HTTP error statuses via parseOpenAIResponsesError", () => {
      const authErr = parseOpenAIResponsesError(
        { status: 401, statusText: "Unauthorized" },
        JSON.stringify({ error: { message: "Invalid API key", code: "invalid_api_key" } }),
      );
      expect(authErr.code).toBe("PROVIDER_AUTH");
      expect(authErr.retryable).toBe(false);

      const rateLimitErr = parseOpenAIResponsesError(
        { status: 429, statusText: "Too Many Requests" },
        JSON.stringify({ error: { message: "Rate limit reached", code: "rate_limit_exceeded" } }),
      );
      expect(rateLimitErr.code).toBe("PROVIDER_RETRYABLE");
      expect(rateLimitErr.retryable).toBe(true);

      const badReqErr = parseOpenAIResponsesError(
        { status: 400, statusText: "Bad Request" },
        JSON.stringify({ error: { message: "Invalid request payload" } }),
      );
      expect(badReqErr.code).toBe("PROVIDER_REQUEST");
    });
  });
});
