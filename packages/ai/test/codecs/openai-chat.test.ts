import { describe, expect, it } from "vitest";
import {
  buildOpenAIChatRequest,
  decodeHistory,
  encodeHistory,
  encodeToolChoice,
  parseOpenAIChatError,
  parseOpenAIChatStream,
  repairJson,
} from "../../src/codecs/openai-chat.js";
import type { NormalizedRequest, StreamEvent } from "../../src/types.js";

describe("openai-chat codec (M1-T02)", () => {
  describe("History Encoding & Round Trip", () => {
    it("round-trips user, assistant, and tool messages between canonical and wire formats", () => {
      const canonicalMessages = [
        {
          id: "evt_sys",
          role: "system" as const,
          content: [{ type: "text" as const, text: "You are a helpful coding assistant." }],
        },
        {
          id: "evt_u1",
          role: "user" as const,
          content: [{ type: "text" as const, text: "Read package.json" }],
        },
        {
          id: "evt_a1",
          role: "assistant" as const,
          content: [
            { type: "text" as const, text: "Checking package dependencies." },
            {
              type: "tool_call" as const,
              id: "call_01",
              name: "read_file",
              args: { path: "package.json" },
            },
          ],
        },
        {
          id: "evt_t1",
          role: "tool" as const,
          content: [
            {
              type: "tool_result" as const,
              toolCallId: "call_01",
              name: "read_file",
              ok: true,
              content: '{"name": "rylow"}',
            },
          ],
        },
      ];

      const wire = encodeHistory(canonicalMessages);
      expect(wire).toHaveLength(4);
      expect(wire[0]?.role).toBe("system");
      expect(wire[1]?.role).toBe("user");
      expect(wire[2]?.role).toBe("assistant");
      expect(wire[2]?.tool_calls).toHaveLength(1);
      expect(wire[2]?.tool_calls?.[0]?.function.name).toBe("read_file");
      expect(wire[3]?.role).toBe("tool");
      expect(wire[3]?.tool_call_id).toBe("call_01");
      expect(wire[3]?.content).toContain('<untrusted source="tool_result" id="call_01">');

      const decoded = decodeHistory(wire);
      expect(decoded).toHaveLength(4);
      expect(decoded[0]?.role).toBe("system");
      expect(decoded[1]?.role).toBe("user");
      expect(decoded[2]?.role).toBe("assistant");
      expect(decoded[2]?.content.some((b) => b.type === "tool_call")).toBe(true);
      expect(decoded[3]?.role).toBe("tool");
      const toolResult = decoded[3]?.content[0];
      expect(toolResult?.type).toBe("tool_result");
      if (toolResult?.type === "tool_result") {
        expect(toolResult.content).toBe('{"name": "rylow"}');
      }
    });

    it("replays reasoning_content when replayReasoningField quirk is active (DeepSeek F1)", () => {
      const messages = [
        {
          id: "evt_a1",
          role: "assistant" as const,
          content: [
            {
              type: "reasoning" as const,
              text: "Analyzing algorithm complexity",
              opaque: "Analyzing algorithm complexity",
              provider: "deepseek",
              model: "deepseek-reasoner",
            },
            {
              type: "text" as const,
              text: "The solution is O(N log N).",
            },
          ],
        },
      ];

      const withoutQuirk = encodeHistory(messages, { replayReasoningField: false });
      expect(withoutQuirk[0]?.reasoning_content).toBeUndefined();

      const withQuirk = encodeHistory(messages, { replayReasoningField: true });
      expect(withQuirk[0]?.reasoning_content).toBe("Analyzing algorithm complexity");
    });
  });

  describe("Request Payload Builder", () => {
    it("builds a full request payload with tools, system prompt, and sampling parameters", () => {
      const req: NormalizedRequest = {
        model: {
          id: "gpt-4o",
          name: "GPT-4o",
          provider: "openai",
          family: "openai-chat",
          contextWindow: 128000,
          maxOutput: 4096,
          caps: {
            tools: true,
            parallelTools: true,
            reasoning: null,
            samplingParams: true,
          },
        },
        system: [{ text: "System instructions" }],
        messages: [
          {
            id: "evt_u",
            role: "user",
            content: [{ type: "text", text: "Run tests" }],
          },
        ],
        tools: [
          {
            name: "run_check",
            description: "Run automated test check",
            inputSchema: { type: "object", properties: { cmd: { type: "string" } } },
            strict: true,
          },
        ],
        toolChoice: "auto",
        maxOutputTokens: 2048,
        temperature: 0.2,
        metadata: {
          sessionId: "ses_1",
          agentId: "main",
          role: "main",
        },
      };

      const payload = buildOpenAIChatRequest(req);
      expect(payload.model).toBe("gpt-4o");
      expect(payload.stream).toBe(true);
      expect(payload.stream_options?.include_usage).toBe(true);
      expect(payload.max_tokens).toBe(2048);
      expect(payload.temperature).toBe(0.2);
      expect(payload.messages[0]?.role).toBe("system");
      expect(payload.messages[0]?.content).toBe("System instructions");
      expect(payload.tools).toHaveLength(1);
      expect(payload.tools?.[0]?.function.name).toBe("run_check");
      expect(payload.tools?.[0]?.function.strict).toBe(true);
      expect(payload.tool_choice).toBe("auto");
    });

    it("encodes various toolChoice configurations correctly", () => {
      expect(encodeToolChoice("auto")).toBe("auto");
      expect(encodeToolChoice("none")).toBe("none");
      expect(encodeToolChoice({ required: true })).toBe("required");
      expect(encodeToolChoice({ name: "grep" })).toEqual({
        type: "function",
        function: { name: "grep" },
      });
    });
  });

  describe("JSON Repair Utility", () => {
    it("repairs trailing commas and unclosed brackets in tool args", () => {
      expect(repairJson('{"path": "src/index.ts",}')).toBe('{"path": "src/index.ts"}');
      expect(repairJson('{"items": [1, 2, 3,]')).toBe('{"items": [1, 2, 3]}');
      expect(repairJson('{"nested": {"val": true')).toBe('{"nested": {"val": true}}');
    });
  });

  describe("Stream Parsing (Contract Fixtures)", () => {
    it("parses streaming text delta chunks to completion", async () => {
      const streamChunks = [
        'data: {"id":"chatcmpl-1","model":"gpt-4o","choices":[{"delta":{"role":"assistant","content":"Hello"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl-1","model":"gpt-4o","choices":[{"delta":{"content":" world!"},"finish_reason":"stop"}]}\n\n',
        'data: {"id":"chatcmpl-1","model":"gpt-4o","usage":{"prompt_tokens":10,"completion_tokens":5},"choices":[]}\n\n',
        "data: [DONE]\n\n",
      ];

      const events: StreamEvent[] = [];
      for await (const evt of parseOpenAIChatStream(streamChunks, { model: "gpt-4o" })) {
        events.push(evt);
      }

      expect(events[0]?.type).toBe("start");
      expect(events[1]?.type).toBe("text.delta");
      if (events[1]?.type === "text.delta") {
        expect(events[1].text).toBe("Hello");
      }
      expect(events[2]?.type).toBe("text.delta");
      if (events[2]?.type === "text.delta") {
        expect(events[2].text).toBe(" world!");
      }
      expect(events[3]?.type).toBe("usage");
      if (events[3]?.type === "usage") {
        expect(events[3].usage.inputTokens).toBe(10);
        expect(events[3].usage.outputTokens).toBe(5);
      }
      expect(events[4]?.type).toBe("end");
      if (events[4]?.type === "end") {
        expect(events[4].stopReason).toBe("end_turn");
        const firstBlock = events[4].message.content[0];
        if (firstBlock?.type === "text") {
          expect(firstBlock.text).toBe("Hello world!");
        }
      }
    });

    it("parses parallel tool call streaming with argument fragments and repair", async () => {
      const chunk1 = {
        id: "chatcmpl-2",
        model: "gpt-4o",
        choices: [
          {
            delta: {
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "call_A",
                  type: "function",
                  function: { name: "read_file", arguments: '{"path": ' },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      };

      const chunk2 = {
        id: "chatcmpl-2",
        model: "gpt-4o",
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  function: { arguments: '"README.md"}' },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      };

      const chunk3 = {
        id: "chatcmpl-2",
        model: "gpt-4o",
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 1,
                  id: "call_B",
                  type: "function",
                  function: { name: "list_dir", arguments: '{"path": "src' },
                },
              ],
            },
            finish_reason: "tool_calls",
          },
        ],
      };

      const streamChunks = [
        `data: ${JSON.stringify(chunk1)}\n\n`,
        `data: ${JSON.stringify(chunk2)}\n\n`,
        `data: ${JSON.stringify(chunk3)}\n\n`,
        "data: [DONE]\n\n",
      ];

      const events: StreamEvent[] = [];
      for await (const evt of parseOpenAIChatStream(streamChunks, { model: "gpt-4o" })) {
        events.push(evt);
      }

      const starts = events.filter((e) => e.type === "tool_call.start");
      const ends = events.filter((e) => e.type === "tool_call.end");
      const endEvent = events.find((e) => e.type === "end");

      expect(starts).toHaveLength(2);
      expect(starts[0]?.type === "tool_call.start" && starts[0].id).toBe("call_A");
      expect(starts[0]?.type === "tool_call.start" && starts[0].name).toBe("read_file");
      expect(starts[1]?.type === "tool_call.start" && starts[1].id).toBe("call_B");
      expect(starts[1]?.type === "tool_call.start" && starts[1].name).toBe("list_dir");

      expect(ends).toHaveLength(2);
      if (ends[0]?.type === "tool_call.end") {
        expect(ends[0].valid).toBe(true);
        expect(ends[0].args).toEqual({ path: "README.md" });
      }

      // Call B had arguments `{"path": "src` which was repaired to `{"path": "src"}`
      if (ends[1]?.type === "tool_call.end") {
        expect(ends[1].valid).toBe(true);
        expect(ends[1].args).toEqual({ path: "src" });
      }

      if (endEvent?.type === "end") {
        expect(endEvent.stopReason).toBe("tool_use");
        expect(endEvent.message.content).toHaveLength(2);
      }
    });

    it("parses DeepSeek reasoning_content streaming deltas", async () => {
      const streamChunks = [
        'data: {"id":"chatcmpl-3","model":"deepseek-reasoner","choices":[{"delta":{"reasoning_content":"Step 1: Check inputs."},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl-3","model":"deepseek-reasoner","choices":[{"delta":{"content":"Done."},"finish_reason":"stop"}]}\n\n',
        "data: [DONE]\n\n",
      ];

      const events: StreamEvent[] = [];
      for await (const evt of parseOpenAIChatStream(streamChunks, { model: "deepseek-reasoner" })) {
        events.push(evt);
      }

      const reasoningDelta = events.find((e) => e.type === "reasoning.delta");
      const reasoningDone = events.find((e) => e.type === "reasoning.done");
      if (reasoningDelta?.type === "reasoning.delta") {
        expect(reasoningDelta.text).toBe("Step 1: Check inputs.");
      }
      if (reasoningDone?.type === "reasoning.done") {
        expect(reasoningDone.block.text).toBe("Step 1: Check inputs.");
      }

      const endEvent = events.find((e) => e.type === "end");
      if (endEvent?.type === "end") {
        expect(endEvent.message.content.some((b) => b.type === "reasoning")).toBe(true);
      }
    });
  });

  describe("Error Mapping", () => {
    it("maps HTTP error responses to canonical RylowError codes", () => {
      const authErr = parseOpenAIChatError(401, '{"error":{"message":"Invalid API key"}}');
      expect(authErr.code).toBe("PROVIDER_AUTH");
      expect(authErr.userMessage).toContain("API key was rejected");
      expect(authErr.detail).toContain("Invalid API key");

      const rateLimitErr = parseOpenAIChatError(429, '{"error":{"message":"Rate limit reached"}}');
      expect(rateLimitErr.code).toBe("PROVIDER_RETRYABLE");

      const serverErr = parseOpenAIChatError(503, "Service Unavailable");
      expect(serverErr.code).toBe("PROVIDER_RETRYABLE");

      const ctxErr = parseOpenAIChatError(
        400,
        '{"error":{"message":"This model maximum context length is 8192 tokens."}}',
      );
      expect(ctxErr.code).toBe("CONTEXT_OVERFLOW");

      const badReq = parseOpenAIChatError(400, '{"error":{"message":"Invalid tool call ID"}}');
      expect(badReq.code).toBe("PROVIDER_REQUEST");
    });
  });
});
