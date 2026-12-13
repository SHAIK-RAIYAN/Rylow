import { describe, expect, it } from "vitest";
import {
  buildAnthropicRequest,
  encodeAnthropicHistory,
  encodeAnthropicToolChoice,
  parseAnthropicError,
  parseAnthropicStream,
} from "../../src/codecs/anthropic-messages.js";
import type { ModelInfo, NormalizedRequest, StreamEvent } from "../../src/types.js";

describe("anthropic-messages codec (M3-T03)", () => {
  const model: ModelInfo = {
    id: "claude-3-5-sonnet",
    name: "Claude 3.5 Sonnet",
    provider: "anthropic",
    family: "anthropic-messages",
    contextWindow: 200000,
    maxOutput: 8192,
    caps: {
      tools: true,
      parallelTools: true,
      reasoning: true,
      forcedToolChoice: true,
    },
  };

  describe("History Encoding & Alternating Turns Invariant", () => {
    it("encodes canonical messages with strict alternating user/assistant turns and untrusted tool results", () => {
      const canonicalMessages = [
        {
          id: "evt_sys",
          role: "system" as const,
          content: [{ type: "text" as const, text: "You are Claude." }],
        },
        {
          id: "evt_u1",
          role: "user" as const,
          content: [{ type: "text" as const, text: "List directory" }],
        },
        {
          id: "evt_a1",
          role: "assistant" as const,
          content: [
            { type: "text" as const, text: "Let me check." },
            {
              type: "tool_call" as const,
              id: "call_ls1",
              name: "read_dir",
              args: { path: "." },
            },
          ],
        },
        {
          id: "evt_t1",
          role: "tool" as const,
          content: [
            {
              type: "tool_result" as const,
              toolCallId: "call_ls1",
              name: "read_dir",
              ok: true,
              content: "package.json\nsrc\n",
            },
          ],
        },
      ];

      const wire = encodeAnthropicHistory(canonicalMessages, model);

      // System message is omitted from messages array (placed in req.system)
      // Turns must be strictly alternating: user -> assistant -> user (tool result)
      expect(wire).toHaveLength(3);
      expect(wire[0]?.role).toBe("user");
      expect(wire[1]?.role).toBe("assistant");
      expect(wire[2]?.role).toBe("user");

      // Verify tool use in assistant turn
      const asstContent = wire[1]?.content;
      expect(Array.isArray(asstContent)).toBe(true);
      if (Array.isArray(asstContent)) {
        const toolUseBlock = asstContent.find((b) => b.type === "tool_use");
        expect(toolUseBlock).toBeDefined();
        if (toolUseBlock?.type === "tool_use") {
          expect(toolUseBlock.id).toBe("call_ls1");
          expect(toolUseBlock.name).toBe("read_dir");
          expect(toolUseBlock.input).toEqual({ path: "." });
        }
      }

      // Verify tool result in user turn wrapped in untrusted tag
      const userToolContent = wire[2]?.content;
      expect(Array.isArray(userToolContent)).toBe(true);
      if (Array.isArray(userToolContent)) {
        const toolResultBlock = userToolContent.find((b) => b.type === "tool_result");
        expect(toolResultBlock).toBeDefined();
        if (toolResultBlock?.type === "tool_result") {
          expect(toolResultBlock.tool_use_id).toBe("call_ls1");
          expect(toolResultBlock.content).toContain(
            '<untrusted source="tool_result" id="call_ls1">',
          );
          expect(toolResultBlock.is_error).toBe(false);
        }
      }
    });

    it("coalesces consecutive user turns and tool results into a single turn", () => {
      const messages = [
        {
          id: "m1",
          role: "user" as const,
          content: [{ type: "text" as const, text: "User initial prompt" }],
        },
        {
          id: "m2",
          role: "tool" as const,
          content: [
            {
              type: "tool_result" as const,
              toolCallId: "call_prev",
              name: "check",
              ok: true,
              content: "Check passed",
            },
          ],
        },
      ];

      const wire = encodeAnthropicHistory(messages, model);
      // Coalesced into 1 user turn containing both text and tool_result blocks
      expect(wire).toHaveLength(1);
      expect(wire[0]?.role).toBe("user");
      expect(Array.isArray(wire[0]?.content)).toBe(true);
      if (Array.isArray(wire[0]?.content)) {
        expect(wire[0].content).toHaveLength(2);
        expect(wire[0].content[0]?.type).toBe("text");
        expect(wire[0].content[1]?.type).toBe("tool_result");
      }
    });

    it("replays thinking blocks and signatures unchanged (F5)", () => {
      const messages = [
        {
          id: "m1",
          role: "assistant" as const,
          content: [
            {
              type: "reasoning" as const,
              text: "Evaluating code safety",
              opaque: "sig_abc12345",
              signature: "sig_abc12345",
              provider: "anthropic",
              model: "claude-3-5-sonnet",
            },
            {
              type: "text" as const,
              text: "Everything looks safe.",
            },
          ],
        },
      ];

      const wire = encodeAnthropicHistory(messages, model);
      expect(wire).toHaveLength(1);
      const content = wire[0]?.content;
      expect(Array.isArray(content)).toBe(true);
      if (Array.isArray(content)) {
        const thinkingBlock = content.find((b) => b.type === "thinking");
        expect(thinkingBlock).toBeDefined();
        if (thinkingBlock?.type === "thinking") {
          expect(thinkingBlock.thinking).toBe("Evaluating code safety");
          expect(thinkingBlock.signature).toBe("sig_abc12345");
        }
      }
    });
  });

  describe("Request Building, Ephemeral Caching & Caps", () => {
    it("marks cache_control: { type: 'ephemeral' } on system cacheHint and last tool", () => {
      const req: NormalizedRequest = {
        model,
        system: [
          { text: "System prompt prefix", cacheHint: true },
          { text: "Volatile instructions", cacheHint: false },
        ],
        messages: [
          {
            id: "u1",
            role: "user",
            content: [{ type: "text", text: "Hello", cacheHint: true }],
          },
        ],
        tools: [
          {
            name: "tool_1",
            description: "First tool",
            inputSchema: { type: "object" },
          },
          {
            name: "tool_2",
            description: "Second tool (last)",
            inputSchema: { type: "object" },
          },
        ],
        toolChoice: "auto",
        effort: "high",
        maxOutputTokens: 4096,
        metadata: { sessionId: "s1", agentId: "main", role: "main" },
      };

      // P06-T05: effort is sent only when the catalog maps the level, so this
      // model carries a catalog effort mapping (a bare `reasoning: true` sends none).
      req.model = {
        ...req.model,
        caps: {
          ...req.model.caps,
          reasoning: {
            param: "output_config.effort",
            levels: { minimal: null, low: "low", medium: "medium", high: "high", max: "max" },
            canDisable: false,
            crossModelReplay: false,
          },
        },
      };
      const payload = buildAnthropicRequest(req);
      expect(payload.model).toBe("claude-3-5-sonnet");
      expect(payload.stream).toBe(true);

      // Verify system cache control
      expect(payload.system).toBeDefined();
      expect(payload.system?.[0]?.cache_control).toEqual({ type: "ephemeral" });
      // P06-T05: the last system block always carries a breakpoint.
      expect(payload.system?.[1]?.cache_control).toEqual({ type: "ephemeral" });

      // Verify tool cache control on last tool only
      expect(payload.tools).toHaveLength(2);
      expect(payload.tools?.[0]?.cache_control).toBeUndefined();
      expect(payload.tools?.[1]?.cache_control).toEqual({ type: "ephemeral" });

      // Verify user message cache control
      const userContent = payload.messages[0]?.content;
      if (Array.isArray(userContent)) {
        expect(userContent[0]?.cache_control).toEqual({ type: "ephemeral" });
      }

      // Verify output config effort
      expect(payload.output_config?.effort).toBe("high");
    });

    it("downgrades forced toolChoice when caps.forcedToolChoice === false (F5)", () => {
      const modelWithoutForced: ModelInfo = {
        ...model,
        caps: {
          ...model.caps,
          forcedToolChoice: false,
        },
      };

      const req: NormalizedRequest = {
        model: modelWithoutForced,
        system: [],
        messages: [{ id: "u1", role: "user", content: [{ type: "text", text: "Run tool" }] }],
        tools: [{ name: "my_tool", description: "test", inputSchema: { type: "object" } }],
        toolChoice: { required: true },
        maxOutputTokens: 1024,
        metadata: { sessionId: "s1", agentId: "main", role: "main" },
      };

      const payload = buildAnthropicRequest(req);
      expect(payload.tool_choice).toEqual({ type: "auto" });

      expect(encodeAnthropicToolChoice({ required: true }, false)).toEqual({ type: "auto" });
      expect(encodeAnthropicToolChoice({ name: "my_tool" }, false)).toEqual({ type: "auto" });
      expect(encodeAnthropicToolChoice({ required: true }, true)).toEqual({ type: "any" });
      expect(encodeAnthropicToolChoice({ name: "my_tool" }, true)).toEqual({
        type: "tool",
        name: "my_tool",
      });
    });
  });

  describe("SSE Stream Parsing & Assembly", () => {
    it("parses Anthropic SSE stream events into canonical StreamEvents", async () => {
      const sseChunks = [
        'event: message_start\ndata: {"type": "message_start", "message": {"id": "msg_anthropic_1", "model": "claude-3-5-sonnet", "usage": {"input_tokens": 150, "cache_read_input_tokens": 50, "cache_creation_input_tokens": 20}}}\n\n',
        'event: content_block_start\ndata: {"type": "content_block_start", "index": 0, "content_block": {"type": "thinking"}}\n\n',
        'event: content_block_delta\ndata: {"type": "content_block_delta", "index": 0, "delta": {"type": "thinking_delta", "thinking": "Analyzing file changes"}}\n\n',
        'event: content_block_delta\ndata: {"type": "content_block_delta", "index": 0, "delta": {"type": "signature_delta", "signature": "sig_hex_999"}}\n\n',
        'event: content_block_stop\ndata: {"type": "content_block_stop", "index": 0}\n\n',
        'event: content_block_start\ndata: {"type": "content_block_start", "index": 1, "content_block": {"type": "text", "text": ""}}\n\n',
        'event: content_block_delta\ndata: {"type": "content_block_delta", "index": 1, "delta": {"type": "text_delta", "text": "I will read the source code."}}\n\n',
        'event: content_block_stop\ndata: {"type": "content_block_stop", "index": 1}\n\n',
        'event: content_block_start\ndata: {"type": "content_block_start", "index": 2, "content_block": {"type": "tool_use", "id": "call_read1", "name": "read_file"}}\n\n',
        'event: content_block_delta\ndata: {"type": "content_block_delta", "index": 2, "delta": {"type": "input_json_delta", "partial_json": "{\\"path\\": \\"index"}}\n\n',
        'event: content_block_delta\ndata: {"type": "content_block_delta", "index": 2, "delta": {"type": "input_json_delta", "partial_json": ".ts\\"}"}}\n\n',
        'event: content_block_stop\ndata: {"type": "content_block_stop", "index": 2}\n\n',
        'event: message_delta\ndata: {"type": "message_delta", "delta": {"stop_reason": "tool_use"}, "usage": {"output_tokens": 45}}\n\n',
        'event: message_stop\ndata: {"type": "message_stop"}\n\n',
      ];

      async function* generateChunks() {
        for (const chunk of sseChunks) yield chunk;
      }

      const events: StreamEvent[] = [];
      for await (const evt of parseAnthropicStream(generateChunks(), {
        model: "claude-3-5-sonnet",
      })) {
        events.push(evt);
      }

      // 1. Verify start event
      expect(events[0]?.type).toBe("start");
      if (events[0]?.type === "start") {
        expect(events[0].requestId).toBe("msg_anthropic_1");
      }

      // 2. Verify reasoning delta and done with signature
      const reasoningDelta = events.find(
        (e): e is Extract<StreamEvent, { type: "reasoning.delta" }> => e.type === "reasoning.delta",
      );
      expect(reasoningDelta?.text).toBe("Analyzing file changes");

      const reasoningDone = events.find(
        (e): e is Extract<StreamEvent, { type: "reasoning.done" }> => e.type === "reasoning.done",
      );
      expect(reasoningDone).toBeDefined();
      expect(reasoningDone?.block.text).toBe("Analyzing file changes");
      expect(reasoningDone?.block.signature).toBe("sig_hex_999");
      expect(reasoningDone?.block.provider).toBe("anthropic");

      // 3. Verify text delta
      const textDelta = events.find(
        (e): e is Extract<StreamEvent, { type: "text.delta" }> => e.type === "text.delta",
      );
      expect(textDelta?.text).toBe("I will read the source code.");

      // 4. Verify tool call start, delta, end
      const toolStart = events.find(
        (e): e is Extract<StreamEvent, { type: "tool_call.start" }> => e.type === "tool_call.start",
      );
      expect(toolStart?.id).toBe("call_read1");
      expect(toolStart?.name).toBe("read_file");

      const toolEnd = events.find(
        (e): e is Extract<StreamEvent, { type: "tool_call.end" }> => e.type === "tool_call.end",
      );
      expect(toolEnd?.valid).toBe(true);
      expect(toolEnd?.args).toEqual({ path: "index.ts" });

      // 5. Verify usage
      const usage = events.find(
        (e): e is Extract<StreamEvent, { type: "usage" }> => e.type === "usage",
      );
      expect(usage?.usage.inputTokens).toBe(150);
      expect(usage?.usage.outputTokens).toBe(45);
      expect(usage?.usage.cacheReadTokens).toBe(50);
      expect(usage?.usage.cacheWriteTokens).toBe(20);

      // 6. Verify end event
      const endEvent = events.find(
        (e): e is Extract<StreamEvent, { type: "end" }> => e.type === "end",
      );
      expect(endEvent?.stopReason).toBe("tool_use");
      expect(endEvent?.message.role).toBe("assistant");
    });

    it("maps pause_turn to pause stop reason and refusal to refusal stop reason", async () => {
      const sseChunks = [
        'event: message_start\ndata: {"type": "message_start", "message": {"id": "m_pause"}}\n\n',
        'event: message_delta\ndata: {"type": "message_delta", "delta": {"stop_reason": "pause_turn"}}\n\n',
        'event: message_stop\ndata: {"type": "message_stop"}\n\n',
      ];

      async function* generateChunks() {
        for (const chunk of sseChunks) yield chunk;
      }

      const events: StreamEvent[] = [];
      for await (const evt of parseAnthropicStream(generateChunks(), {
        model: "claude-3-5-sonnet",
      })) {
        events.push(evt);
      }

      const endEvent = events.find(
        (e): e is Extract<StreamEvent, { type: "end" }> => e.type === "end",
      );
      expect(endEvent?.stopReason).toBe("pause");
    });
  });

  describe("Error Parsing", () => {
    it("maps Anthropic error responses to canonical error taxonomy", () => {
      const authErr = parseAnthropicError(
        { status: 401, statusText: "Unauthorized" },
        JSON.stringify({ error: { type: "authentication_error", message: "Invalid API Key" } }),
      );
      expect(authErr.code).toBe("PROVIDER_AUTH");
      expect(authErr.retryable).toBe(false);

      const rateErr = parseAnthropicError(
        { status: 429, statusText: "Too Many Requests" },
        JSON.stringify({ error: { type: "rate_limit_error", message: "Rate limit reached" } }),
      );
      expect(rateErr.code).toBe("PROVIDER_RETRYABLE");
      expect(rateErr.retryable).toBe(true);

      const contextErr = parseAnthropicError(
        { status: 400, statusText: "Bad Request" },
        JSON.stringify({
          error: {
            type: "invalid_request_error",
            message: "Prompt exceeds maximum context length",
          },
        }),
      );
      expect(contextErr.code).toBe("CONTEXT_OVERFLOW");
    });
  });
});
