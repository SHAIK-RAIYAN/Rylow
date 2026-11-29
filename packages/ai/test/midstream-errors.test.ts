import { ErrorCode, type RylowError } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import { parseAnthropicStream } from "../src/codecs/anthropic-messages.js";
import { parseGeminiStream } from "../src/codecs/google-genai.js";
import { parseOpenAIChatStream } from "../src/codecs/openai-chat.js";
import { parseOpenAIResponsesStream } from "../src/codecs/openai-responses.js";

describe("P06-T01: Mid-stream errors and stream truncation detection", () => {
  describe("Anthropic mid-stream errors and truncation", () => {
    it("throws retryable error on overloaded_error mid-stream", async () => {
      async function* generateChunks() {
        yield 'event: message_start\ndata: {"type": "message_start", "message": {"id": "msg_1", "model": "claude-3-5-sonnet"}}\n\n';
        yield 'event: content_block_start\ndata: {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}}\n\n';
        yield 'event: content_block_delta\ndata: {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "Starting response..."}}\n\n';
        yield 'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n';
      }

      let thrownErr: RylowError | null = null;
      try {
        for await (const _ of parseAnthropicStream(generateChunks(), {
          model: "claude-3-5-sonnet",
        })) {
          // consume
        }
      } catch (err) {
        thrownErr = err as RylowError;
      }

      expect(thrownErr).toBeDefined();
      expect(thrownErr?.retryable).toBe(true);
    });

    it("throws PROVIDER_STREAM_TRUNCATED when stream ends without message_stop", async () => {
      async function* generateChunks() {
        yield 'event: message_start\ndata: {"type": "message_start", "message": {"id": "msg_1", "model": "claude-3-5-sonnet"}}\n\n';
        yield 'event: content_block_start\ndata: {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}}\n\n';
        yield 'event: content_block_delta\ndata: {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "Abrupt cut"}}\n\n';
      }

      let thrownErr: RylowError | null = null;
      try {
        for await (const _ of parseAnthropicStream(generateChunks(), {
          model: "claude-3-5-sonnet",
        })) {
          // consume
        }
      } catch (err) {
        thrownErr = err as RylowError;
      }

      expect(thrownErr).toBeDefined();
      expect(thrownErr?.code).toBe(ErrorCode.PROVIDER_STREAM_TRUNCATED);
      expect(thrownErr?.retryable).toBe(true);
    });
  });

  describe("OpenAI Chat mid-stream errors and truncation", () => {
    it("throws error when data chunk contains error object", async () => {
      async function* generateChunks() {
        yield 'data: {"id":"chatcmpl-1","choices":[{"delta":{"content":"Hello"}}]}\n\n';
        yield 'data: {"error":{"message":"upstream","code":502}}\n\n';
      }

      let thrownErr: RylowError | null = null;
      try {
        for await (const _ of parseOpenAIChatStream(generateChunks(), { model: "gpt-4o" })) {
          // consume
        }
      } catch (err) {
        thrownErr = err as RylowError;
      }

      expect(thrownErr).toBeDefined();
      expect(thrownErr?.retryable).toBe(true);
      expect(thrownErr?.cause?.status).toBe(502);
    });

    it("throws PROVIDER_STREAM_TRUNCATED when stream ends without [DONE] or finish_reason", async () => {
      async function* generateChunks() {
        yield 'data: {"id":"chatcmpl-1","choices":[{"delta":{"content":"Truncated response"}}]}\\n\\n';
      }

      let thrownErr: RylowError | null = null;
      try {
        for await (const _ of parseOpenAIChatStream(generateChunks(), { model: "gpt-4o" })) {
          // consume
        }
      } catch (err) {
        thrownErr = err as RylowError;
      }

      expect(thrownErr).toBeDefined();
      expect(thrownErr?.code).toBe(ErrorCode.PROVIDER_STREAM_TRUNCATED);
      expect(thrownErr?.retryable).toBe(true);
    });
  });

  describe("OpenAI Responses mid-stream errors and truncation", () => {
    it("throws error when response.failed arrives mid-stream", async () => {
      async function* generateChunks() {
        yield 'event: response.created\ndata: {"type":"response.created","response":{"id":"resp_1"}}\n\n';
        yield 'event: response.output_item.added\ndata: {"type":"response.output_item.added","output_index":0,"item":{"type":"message","role":"assistant","content":[]}}\n\n';
        yield 'event: response.content_part.added\ndata: {"type":"response.content_part.added","output_index":0,"content_index":0,"part":{"type":"text","text":""}}\n\n';
        yield 'event: response.text.delta\ndata: {"type":"response.text.delta","output_index":0,"content_index":0,"delta":"Hello"}\n\n';
        yield 'event: response.failed\ndata: {"type":"response.failed","response":{"error":{"message":"Rate limit exceeded","code":"rate_limit_exceeded"}}}\n\n';
      }

      let thrownErr: RylowError | null = null;
      try {
        for await (const _ of parseOpenAIResponsesStream(generateChunks(), { model: "gpt-4o" })) {
          // consume
        }
      } catch (err) {
        thrownErr = err as RylowError;
      }

      expect(thrownErr).toBeDefined();
      expect(thrownErr?.retryable).toBe(true);
      expect(thrownErr?.cause?.status).toBe(429);
    });

    it("throws PROVIDER_STREAM_TRUNCATED when Responses stream ends without completion marker", async () => {
      async function* generateChunks() {
        yield 'event: response.created\ndata: {"type":"response.created","response":{"id":"resp_1"}}\n\n';
        yield 'event: response.text.delta\ndata: {"type":"response.text.delta","output_index":0,"content_index":0,"delta":"Truncated"}\n\n';
      }

      let thrownErr: RylowError | null = null;
      try {
        for await (const _ of parseOpenAIResponsesStream(generateChunks(), { model: "gpt-4o" })) {
          // consume
        }
      } catch (err) {
        thrownErr = err as RylowError;
      }

      expect(thrownErr).toBeDefined();
      expect(thrownErr?.code).toBe(ErrorCode.PROVIDER_STREAM_TRUNCATED);
      expect(thrownErr?.retryable).toBe(true);
    });
  });

  describe("Google GenAI mid-stream errors and truncation", () => {
    it("throws error when chunk.error arrives mid-stream", async () => {
      async function* generateChunks() {
        yield 'data: {"candidates":[{"content":{"parts":[{"text":"Thinking..."}]}}]}\n\n';
        yield 'data: {"error":{"code":503,"message":"Model overloaded","status":"UNAVAILABLE"}}\n\n';
      }

      let thrownErr: RylowError | null = null;
      try {
        for await (const _ of parseGeminiStream(generateChunks(), { model: "gemini-2.0-flash" })) {
          // consume
        }
      } catch (err) {
        thrownErr = err as RylowError;
      }

      expect(thrownErr).toBeDefined();
      expect(thrownErr?.retryable).toBe(true);
      expect(thrownErr?.cause?.status).toBe(503);
    });

    it("throws PROVIDER_STREAM_TRUNCATED when Gemini stream ends without finishReason", async () => {
      async function* generateChunks() {
        yield 'data: {"candidates":[{"content":{"parts":[{"text":"Abrupt cut"}]}}]}\n\n';
      }

      let thrownErr: RylowError | null = null;
      try {
        for await (const _ of parseGeminiStream(generateChunks(), { model: "gemini-2.0-flash" })) {
          // consume
        }
      } catch (err) {
        thrownErr = err as RylowError;
      }

      expect(thrownErr).toBeDefined();
      expect(thrownErr?.code).toBe(ErrorCode.PROVIDER_STREAM_TRUNCATED);
      expect(thrownErr?.retryable).toBe(true);
    });
  });
});
