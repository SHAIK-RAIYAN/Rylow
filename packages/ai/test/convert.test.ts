import type { CanonicalMessage } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import { convertHistory, validateToolPairIntegrity } from "../src/convert.js";

describe("History Conversion & Tool Pair Integrity (M2-T10)", () => {
  describe("validateToolPairIntegrity", () => {
    it("accepts valid paired tool calls and tool results", () => {
      const messages: CanonicalMessage[] = [
        {
          role: "user",
          content: [{ type: "text", text: "Read config" }],
        },
        {
          role: "assistant",
          content: [
            {
              type: "tool_call",
              id: "call_read_1",
              name: "read_file",
              args: { path: "config.json" },
            },
          ],
        },
        {
          role: "tool",
          content: [
            {
              type: "tool_result",
              toolCallId: "call_read_1",
              name: "read_file",
              content: '{"port": 8080}',
              ok: true,
            },
          ],
        },
      ];

      const check = validateToolPairIntegrity(messages);
      expect(check.valid).toBe(true);
      expect(check.errors).toHaveLength(0);
    });

    it("detects orphan tool calls without results", () => {
      const messages: CanonicalMessage[] = [
        {
          role: "assistant",
          content: [
            {
              type: "tool_call",
              id: "call_orphan",
              name: "read_file",
              args: {},
            },
          ],
        },
      ];

      const check = validateToolPairIntegrity(messages);
      expect(check.valid).toBe(false);
      expect(check.errors.some((e) => e.includes("call_orphan"))).toBe(true);
    });

    it("detects orphan tool results without calls", () => {
      const messages: CanonicalMessage[] = [
        {
          role: "tool",
          content: [
            {
              type: "tool_result",
              toolCallId: "call_nonexistent",
              name: "read_file",
              content: "data",
              ok: true,
            },
          ],
        },
      ];

      const check = validateToolPairIntegrity(messages);
      expect(check.valid).toBe(false);
      expect(check.errors.some((e) => e.includes("call_nonexistent"))).toBe(true);
    });

    it("detects duplicate tool_call IDs", () => {
      const messages: CanonicalMessage[] = [
        {
          role: "assistant",
          content: [
            { type: "tool_call", id: "call_dup", name: "tool_a", args: {} },
            { type: "tool_call", id: "call_dup", name: "tool_b", args: {} },
          ],
        },
      ];

      const check = validateToolPairIntegrity(messages);
      expect(check.valid).toBe(false);
      expect(check.errors.some((e) => e.includes("Duplicate tool_call id"))).toBe(true);
    });
  });

  describe("convertHistory", () => {
    it("preserves reasoning blocks when switching to the same model", () => {
      const messages: CanonicalMessage[] = [
        {
          role: "assistant",
          content: [
            {
              type: "reasoning",
              text: "Analyzing project structure",
              opaque: "opaque_token_123",
              provider: "anthropic",
              model: "claude-3-5-sonnet",
            },
            { type: "text", text: "Found 5 files" },
          ],
        },
      ];

      const result = convertHistory(messages, {
        sourceModel: "claude-3-5-sonnet",
        sourceProvider: "anthropic",
        sourceFamily: "anthropic-messages",
        targetModel: "claude-3-5-sonnet",
        targetProvider: "anthropic",
        targetFamily: "anthropic-messages",
      });

      expect(result.droppedBlocks).toBe(0);
      expect(result.droppedReasoningCount).toBe(0);
      expect(result.messages[0]?.content.some((b) => b.type === "reasoning")).toBe(true);
    });

    it("preserves reasoning when switching within same provider and family", () => {
      const messages: CanonicalMessage[] = [
        {
          role: "assistant",
          content: [
            {
              type: "reasoning",
              text: "Deep thinking",
              opaque: "opaque_bytes",
            },
            { type: "text", text: "Ready." },
          ],
        },
      ];

      const result = convertHistory(messages, {
        sourceModel: "claude-3-5-sonnet",
        sourceProvider: "anthropic",
        sourceFamily: "anthropic-messages",
        targetModel: "claude-3-opus",
        targetProvider: "anthropic",
        targetFamily: "anthropic-messages",
      });

      expect(result.droppedBlocks).toBe(0);
      expect(result.messages[0]?.content.some((b) => b.type === "reasoning")).toBe(true);
    });

    it("drops foreign reasoning when switching providers and injects summary note", () => {
      const messages: CanonicalMessage[] = [
        {
          role: "assistant",
          content: [
            {
              type: "reasoning",
              text: "Calculated hash of input files",
              opaque: "sig_abc",
              provider: "anthropic",
            },
            { type: "text", text: "Hash computed: 0xDEADBEEF" },
          ],
        },
      ];

      const result = convertHistory(messages, {
        sourceModel: "claude-3-5-sonnet",
        sourceProvider: "anthropic",
        sourceFamily: "anthropic-messages",
        targetModel: "gpt-4o",
        targetProvider: "openai",
        targetFamily: "openai-chat",
      });

      expect(result.droppedBlocks).toBe(1);
      expect(result.droppedReasoningCount).toBe(1);
      expect(result.messages[0]?.content.some((b) => b.type === "reasoning")).toBe(false);

      const textBlock = result.messages[0]?.content.find((b) => b.type === "text");
      expect(textBlock?.type).toBe("text");
      if (textBlock && textBlock.type === "text") {
        expect(textBlock.text).toContain(
          "[prior reasoning summary: Calculated hash of input files]",
        );
        expect(textBlock.text).toContain("Hash computed: 0xDEADBEEF");
      }
    });

    it("drops opaque reasoning without text and adds fallback note", () => {
      const messages: CanonicalMessage[] = [
        {
          role: "assistant",
          content: [
            {
              type: "reasoning",
              opaque: "encrypted_stream_bytes",
              provider: "deepseek",
            },
            { type: "text", text: "Next action planned" },
          ],
        },
      ];

      const result = convertHistory(messages, {
        sourceModel: "deepseek-r1",
        targetModel: "gemini-2.0-flash",
        targetProvider: "google",
        targetFamily: "google-genai",
      });

      expect(result.droppedReasoningCount).toBe(1);
      const textBlock = result.messages[0]?.content.find((b) => b.type === "text");
      if (textBlock && textBlock.type === "text") {
        expect(textBlock.text).toContain("earlier reasoning dropped on model switch");
      }
    });

    it("synthesizes missing tool_result when an orphan tool_call exists", () => {
      const messages: CanonicalMessage[] = [
        {
          role: "assistant",
          content: [
            {
              type: "tool_call",
              id: "call_dangling",
              name: "run_check",
              args: { kind: "test" },
            },
          ],
        },
      ];

      const result = convertHistory(messages, {
        targetModel: "gpt-4o",
      });

      // Synthetic tool_result message must be inserted
      expect(result.messages).toHaveLength(2);
      const toolMsg = result.messages[1];
      expect(toolMsg?.role).toBe("tool");
      expect(toolMsg?.content[0]?.type).toBe("tool_result");

      const pairCheck = validateToolPairIntegrity(result.messages);
      expect(pairCheck.valid).toBe(true);
    });

    it("drops orphan tool_result without matching tool_call", () => {
      const messages: CanonicalMessage[] = [
        {
          role: "tool",
          content: [
            {
              type: "tool_result",
              toolCallId: "call_ghost",
              name: "read_file",
              content: "orphaned content",
              ok: true,
            },
          ],
        },
      ];

      const result = convertHistory(messages, {
        targetModel: "gpt-4o",
      });

      expect(result.droppedBlocks).toBe(1);
      expect(result.messages).toHaveLength(0); // Empty tool message dropped
    });

    it("sanitizes long tool names and updates call and result synchronously", () => {
      const longName =
        "mcp__very_long_server_name_that_exceeds_sixty_four_characters_limit_by_far_tool";
      const messages: CanonicalMessage[] = [
        {
          role: "assistant",
          content: [
            {
              type: "tool_call",
              id: "call_long",
              name: longName,
              args: { x: 1 },
            },
          ],
        },
        {
          role: "tool",
          content: [
            {
              type: "tool_result",
              toolCallId: "call_long",
              name: longName,
              content: "ok",
              ok: true,
            },
          ],
        },
      ];

      const result = convertHistory(messages, {
        targetModel: "claude-3-5-sonnet",
        maxToolNameLength: 40,
      });

      expect(result.mappedNames[longName]).toBeDefined();
      const mapped = result.mappedNames[longName];
      expect(mapped?.length).toBeLessThanOrEqual(40);

      const callBlock = result.messages[0]?.content[0];
      const resultBlock = result.messages[1]?.content[0];

      if (callBlock?.type === "tool_call" && resultBlock?.type === "tool_result") {
        expect(callBlock.name).toBe(mapped);
        expect(resultBlock.name).toBe(mapped);
      }

      const integrity = validateToolPairIntegrity(result.messages);
      expect(integrity.valid).toBe(true);
    });

    it("degrades tool calls to text if target model lacks tool capabilities", () => {
      const messages: CanonicalMessage[] = [
        {
          role: "assistant",
          content: [
            {
              type: "tool_call",
              id: "call_1",
              name: "grep",
              args: { pattern: "TODO" },
            },
          ],
        },
        {
          role: "tool",
          content: [
            {
              type: "tool_result",
              toolCallId: "call_1",
              name: "grep",
              content: "found 1",
              ok: true,
            },
          ],
        },
      ];

      const result = convertHistory(messages, {
        targetModel: "small-chat-only-model",
        targetCaps: { tools: false },
      });

      const firstBlock = result.messages[0]?.content[0];
      expect(firstBlock?.type).toBe("text");
      if (firstBlock && firstBlock.type === "text") {
        expect(firstBlock.text).toContain("[tool call: grep");
      }

      const secondBlock = result.messages[1]?.content[0];
      expect(secondBlock?.type).toBe("text");
      if (secondBlock && secondBlock.type === "text") {
        expect(secondBlock.text).toContain("[tool result: grep");
      }
    });
  });
});
