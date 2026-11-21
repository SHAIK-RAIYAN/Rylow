import { describe, expect, it } from "vitest";
import {
  canonicalMessageSchema,
  contentBlockSchema,
  createAssistantMessage,
  createTextMessage,
  createToolResultMessage,
  imageBlockSchema,
  messageRoleSchema,
  reasoningBlockSchema,
  textBlockSchema,
  toolCallBlockSchema,
  toolResultBlockSchema,
} from "../src/messages.js";

describe("Messages module", () => {
  describe("Text block", () => {
    it("accepts valid text block", () => {
      const block = { type: "text" as const, text: "Hello world" };
      expect(textBlockSchema.parse(block)).toEqual(block);
      expect(contentBlockSchema.parse(block)).toEqual(block);
    });

    it("rejects invalid text block", () => {
      expect(() => textBlockSchema.parse({ type: "text" })).toThrow();
      expect(() => textBlockSchema.parse({ type: "other", text: "hi" })).toThrow();
    });
  });

  describe("Image block", () => {
    it("accepts valid image block", () => {
      const block = {
        type: "image" as const,
        mimeType: "image/png",
        data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        alt: "A red dot",
      };
      expect(imageBlockSchema.parse(block)).toEqual(block);
      expect(contentBlockSchema.parse(block)).toEqual(block);
    });

    it("rejects invalid image block", () => {
      expect(() => imageBlockSchema.parse({ type: "image", mimeType: "" })).toThrow();
      expect(() =>
        imageBlockSchema.parse({ type: "image", mimeType: "image/png", data: "" }),
      ).toThrow();
    });
  });

  describe("Tool call block", () => {
    it("accepts valid tool call block", () => {
      const block = {
        type: "tool_call" as const,
        id: "call_abc123",
        name: "read_file",
        args: { path: "src/index.ts", lineRange: [1, 10] },
      };
      expect(toolCallBlockSchema.parse(block)).toEqual(block);
      expect(contentBlockSchema.parse(block)).toEqual(block);
    });

    it("rejects invalid tool call block", () => {
      expect(() =>
        toolCallBlockSchema.parse({ type: "tool_call", id: "", name: "read" }),
      ).toThrow();
      expect(() =>
        toolCallBlockSchema.parse({ type: "tool_call", id: "1", name: "", args: {} }),
      ).toThrow();
      expect(() =>
        toolCallBlockSchema.parse({
          type: "tool_call",
          id: "1",
          name: "read",
          args: "not-an-object",
        }),
      ).toThrow();
    });
  });

  describe("Tool result block", () => {
    it("accepts valid tool result block with string content", () => {
      const block = {
        type: "tool_result" as const,
        toolCallId: "call_abc123",
        name: "read_file",
        content: "File contents here",
        ok: true,
        artifactId: "art_01HZX48S2N57D1H8K4NRPW9Q00",
      };
      expect(toolResultBlockSchema.parse(block)).toEqual(block);
      expect(contentBlockSchema.parse(block)).toEqual(block);
    });

    it("accepts valid tool result block with nested content blocks and error", () => {
      const block = {
        type: "tool_result" as const,
        toolCallId: "call_abc123",
        name: "run_check",
        content: [
          { type: "text" as const, text: "Tests failed" },
          { type: "image" as const, mimeType: "image/png", data: "base64data" },
        ],
        ok: false,
        error: "EXIT_NONZERO",
      };
      expect(toolResultBlockSchema.parse(block)).toEqual(block);
      expect(contentBlockSchema.parse(block)).toEqual(block);
    });

    it("rejects invalid tool result block", () => {
      expect(() => toolResultBlockSchema.parse({ type: "tool_result", toolCallId: "" })).toThrow();
      expect(() =>
        toolResultBlockSchema.parse({
          type: "tool_result",
          toolCallId: "1",
          name: "test",
          content: 123,
          ok: true,
        }),
      ).toThrow();
    });
  });

  describe("Reasoning block", () => {
    it("accepts valid reasoning block", () => {
      const block = {
        type: "reasoning" as const,
        text: "Thinking about the task...",
        opaque: "encrypted-payload",
        signature: "sig_abc",
        provider: "deepseek",
        model: "deepseek-r1",
      };
      expect(reasoningBlockSchema.parse(block)).toEqual(block);
      expect(contentBlockSchema.parse(block)).toEqual(block);
    });

    it("rejects invalid reasoning block", () => {
      expect(() => reasoningBlockSchema.parse({ type: "wrong_type", text: "think" })).toThrow();
    });
  });

  describe("Canonical Message", () => {
    it("accepts valid message with various roles and content", () => {
      expect(messageRoleSchema.parse("user")).toBe("user");
      expect(messageRoleSchema.parse("assistant")).toBe("assistant");
      expect(messageRoleSchema.parse("system")).toBe("system");
      expect(messageRoleSchema.parse("tool")).toBe("tool");
      expect(() => messageRoleSchema.parse("invalid_role")).toThrow();

      const userMsg = createTextMessage("user", "Hello Rylow!");
      expect(canonicalMessageSchema.parse(userMsg)).toEqual(userMsg);

      const assistantMsg = createAssistantMessage([
        { type: "reasoning", text: "Analyzing request" },
        { type: "text", text: "I will check the directory." },
        { type: "tool_call", id: "call_1", name: "list_dir", args: { path: "." } },
      ]);
      expect(canonicalMessageSchema.parse(assistantMsg)).toEqual(assistantMsg);

      const toolMsg = createToolResultMessage("call_1", "list_dir", "file1.txt\nfile2.txt", true);
      expect(canonicalMessageSchema.parse(toolMsg)).toEqual(toolMsg);
    });

    it("rejects empty message content", () => {
      expect(() =>
        canonicalMessageSchema.parse({
          role: "user",
          content: [],
        }),
      ).toThrow();
    });
  });
});
