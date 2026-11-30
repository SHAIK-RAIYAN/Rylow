import type { Message, ToolSpec } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import {
  buildOpenAIChatRequest,
  encodeHistory,
  parseOpenAIChatStream,
} from "../src/codecs/openai-chat.js";
import { cleanModelId } from "../src/model-id.js";
import { deepseekProvider } from "../src/providers/deepseek.js";
import type { NormalizedRequest } from "../src/types.js";

describe("P06-T04: DeepSeek reasoning replay with clean model ID", () => {
  it("cleanModelId correctly strips provider prefix", () => {
    expect(cleanModelId("deepseek/deepseek-reasoner", "deepseek")).toBe("deepseek-reasoner");
    expect(cleanModelId("deepseek/deepseek-reasoner")).toBe("deepseek-reasoner");
    expect(cleanModelId("openrouter/deepseek/deepseek-reasoner", "openrouter")).toBe(
      "deepseek/deepseek-reasoner",
    );
    expect(cleanModelId("deepseek-reasoner")).toBe("deepseek-reasoner");
  });

  it("streams DeepSeek reasoning + tool calls, and replays reasoning_content when model ID has provider prefix", async () => {
    const sseChunks = [
      'data: {"id":"chatcmpl-1","choices":[{"delta":{"role":"assistant","reasoning_content":"Let us analyze "},"index":0}]}\n\n',
      'data: {"id":"chatcmpl-1","choices":[{"delta":{"reasoning_content":"the project requirements."},"index":0}]}\n\n',
      'data: {"id":"chatcmpl-1","choices":[{"delta":{"content":""},"index":0}]}\n\n',
      'data: {"id":"chatcmpl-1","choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_read_1","type":"function","function":{"name":"read_file","arguments":"{\\"path\\": \\"package.json\\"}"}}]},"index":0}]}\n\n',
      'data: {"id":"chatcmpl-1","choices":[{"delta":{},"finish_reason":"tool_calls","index":0}]}\n\n',
      "data: [DONE]\n\n",
    ];

    async function* byteStream() {
      for (const chunk of sseChunks) {
        yield new TextEncoder().encode(chunk);
      }
    }

    // 1. Stream DeepSeek fixture using cleaned model ID as client.ts now does
    const targetModelId = cleanModelId("deepseek/deepseek-reasoner", "deepseek");
    const stream = parseOpenAIChatStream(byteStream(), {
      model: targetModelId,
      quirks: deepseekProvider.quirks,
    });

    let assistantMessage: Message | undefined;
    for await (const event of stream) {
      if (event.type === "end") {
        assistantMessage = event.message;
      }
    }

    expect(assistantMessage).toBeDefined();
    expect(assistantMessage?.role).toBe("assistant");
    if (!assistantMessage) {
      throw new Error("assistantMessage must be defined");
    }
    const reasoningBlock = assistantMessage.content.find((b) => b.type === "reasoning");
    expect(reasoningBlock).toBeDefined();
    expect(reasoningBlock?.type === "reasoning" && reasoningBlock.text).toBe(
      "Let us analyze the project requirements.",
    );
    // Block model was tagged with cleaned model ID: "deepseek-reasoner"
    expect(reasoningBlock?.type === "reasoning" && reasoningBlock.model).toBe("deepseek-reasoner");

    // 2. Feed the resulting assistant message back into the request builder, with tools present
    const toolResult: Message = {
      id: "msg_tool_1",
      role: "tool",
      content: [
        {
          type: "tool_result",
          toolCallId: "call_read_1",
          name: "read_file",
          ok: true,
          content: '{"name": "rylow"}',
        },
      ],
    };

    const toolSpec: ToolSpec = {
      name: "read_file",
      description: "Read a file from disk",
      inputSchema: {
        type: "object",
        properties: { path: { type: "string" } },
        required: ["path"],
      },
    };

    // The normalized request uses the full catalog model ID: "deepseek/deepseek-reasoner"
    const req: NormalizedRequest = {
      model: {
        id: "deepseek/deepseek-reasoner",
        name: "DeepSeek Reasoner",
        provider: "deepseek",
        contextWindow: 64000,
        maxOutputTokens: 8192,
        caps: {
          tools: true,
          reasoning: true,
          streaming: true,
        },
      },
      system: [],
      messages: [
        {
          id: "msg_user_1",
          role: "user",
          content: [{ type: "text", text: "Read package.json" }],
        },
        assistantMessage,
        toolResult,
      ],
      tools: [toolSpec],
      maxOutputTokens: 4096,
    };

    const payload = buildOpenAIChatRequest(req, deepseekProvider.quirks);

    // 3. Assert wire assistant message includes reasoning_content
    const wireAssistant = payload.messages.find((m) => m.role === "assistant");
    expect(wireAssistant).toBeDefined();
    expect(wireAssistant?.reasoning_content).toBe("Let us analyze the project requirements.");
    expect(wireAssistant?.tool_calls).toHaveLength(1);
    expect(wireAssistant?.tool_calls?.[0]?.function.name).toBe("read_file");
  });

  it("replays reasoning_content when assistant message was tagged with provider-prefixed model ID and currentModel is stripped", () => {
    const assistantMsg: Message = {
      id: "msg_assistant_1",
      role: "assistant",
      content: [
        {
          type: "reasoning",
          text: "Pre-execution deduction",
          model: "deepseek/deepseek-reasoner", // prefixed
        },
        {
          type: "tool_call",
          id: "call_1",
          name: "test_tool",
          args: {},
        },
      ],
    };

    const wire = encodeHistory(
      [assistantMsg],
      deepseekProvider.quirks,
      "deepseek-reasoner", // stripped
      true, // tools present
    );

    const wireAssistant = wire.find((m) => m.role === "assistant");
    expect(wireAssistant?.reasoning_content).toBe("Pre-execution deduction");
  });

  it("does not replay reasoning_content from a completely different model (e.g. Claude -> DeepSeek)", () => {
    const assistantMsg: Message = {
      id: "msg_assistant_1",
      role: "assistant",
      content: [
        {
          type: "reasoning",
          text: "Claude thoughts",
          model: "anthropic/claude-3-7-sonnet",
        },
        {
          type: "tool_call",
          id: "call_1",
          name: "test_tool",
          args: {},
        },
      ],
    };

    const wire = encodeHistory([assistantMsg], deepseekProvider.quirks, "deepseek-reasoner", true);

    const wireAssistant = wire.find((m) => m.role === "assistant");
    expect(wireAssistant?.reasoning_content).toBeUndefined();
  });
});
