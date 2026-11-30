import type { StreamEvent } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import { parseAnthropicStream } from "../src/codecs/anthropic-messages.js";
import { parseOpenAIChatStream } from "../src/codecs/openai-chat.js";
import { parseOpenAIResponsesStream } from "../src/codecs/openai-responses.js";

describe("P06-T03: Truncated tool args are never executed", () => {
  describe("Anthropic codec", () => {
    it("marks repaired tool calls as valid: false with TOOL_ARGS_TRUNCATED when stop_reason is max_tokens", async () => {
      const sseChunks = [
        'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","model":"claude-3-5-sonnet","usage":{"input_tokens":10}}}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"call_write_1","name":"write_file"}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"a\\",\\"content\\":\\"abc"}}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"max_tokens"},"usage":{"output_tokens":20}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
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

      const toolEnd = events.find(
        (e): e is Extract<StreamEvent, { type: "tool_call.end" }> => e.type === "tool_call.end",
      );
      expect(toolEnd).toBeDefined();
      expect(toolEnd?.valid).toBe(false);
      expect(toolEnd?.error).toBe("TOOL_ARGS_TRUNCATED");
      expect(toolEnd?.argsRaw).toBe('{"path":"a","content":"abc');
    });

    it("keeps complete valid tool calls valid: true even if stop_reason is max_tokens elsewhere", async () => {
      const sseChunks = [
        'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","model":"claude-3-5-sonnet","usage":{"input_tokens":10}}}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"call_write_1","name":"write_file"}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"a\\",\\"content\\":\\"abc\\"}"}}\n\n',
        'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"max_tokens"},"usage":{"output_tokens":20}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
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

      const toolEnd = events.find(
        (e): e is Extract<StreamEvent, { type: "tool_call.end" }> => e.type === "tool_call.end",
      );
      expect(toolEnd).toBeDefined();
      expect(toolEnd?.valid).toBe(true);
      expect(toolEnd?.error).toBeUndefined();
    });
  });

  describe("OpenAI Chat codec", () => {
    it("marks repaired tool calls as valid: false with TOOL_ARGS_TRUNCATED when finish_reason is length", async () => {
      const sseChunks = [
        'data: {"id":"chatcmpl-1","choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"write_file","arguments":"{\\"path\\":\\"test.txt\\",\\"content\\":\\"hello"}}]}}]}\n\n',
        'data: {"id":"chatcmpl-1","choices":[{"index":0,"delta":{},"finish_reason":"length"}]}\n\n',
        "data: [DONE]\n\n",
      ];

      async function* generateChunks() {
        for (const chunk of sseChunks) yield chunk;
      }

      const events: StreamEvent[] = [];
      for await (const evt of parseOpenAIChatStream(generateChunks(), {
        model: "gpt-4o",
      })) {
        events.push(evt);
      }

      const toolEnd = events.find(
        (e): e is Extract<StreamEvent, { type: "tool_call.end" }> => e.type === "tool_call.end",
      );
      expect(toolEnd).toBeDefined();
      expect(toolEnd?.valid).toBe(false);
      expect(toolEnd?.error).toBe("TOOL_ARGS_TRUNCATED");
    });
  });

  describe("OpenAI Responses codec", () => {
    it("marks repaired tool calls as valid: false with TOOL_ARGS_TRUNCATED when incomplete_details reason is max_output_tokens", async () => {
      const sseChunks = [
        'event: response.output_item.added\ndata: {"output_index":0,"item":{"type":"function_call","call_id":"call_resp_1","name":"write_file"}}\n\n',
        'event: response.function_call_arguments.delta\ndata: {"output_index":0,"delta":"{\\"path\\":\\"out.txt\\",\\"content\\":\\"incomplete"}\n\n',
        'event: response.incomplete\ndata: {"response":{"status":"incomplete","incomplete_details":{"reason":"max_output_tokens"}}}\n\n',
      ];

      async function* generateChunks() {
        for (const chunk of sseChunks) yield chunk;
      }

      const events: StreamEvent[] = [];
      for await (const evt of parseOpenAIResponsesStream(generateChunks(), {
        model: "gpt-4o",
      })) {
        events.push(evt);
      }

      const toolEnd = events.find(
        (e): e is Extract<StreamEvent, { type: "tool_call.end" }> => e.type === "tool_call.end",
      );
      expect(toolEnd).toBeDefined();
      expect(toolEnd?.valid).toBe(false);
      expect(toolEnd?.error).toBe("TOOL_ARGS_TRUNCATED");
    });
  });
});
