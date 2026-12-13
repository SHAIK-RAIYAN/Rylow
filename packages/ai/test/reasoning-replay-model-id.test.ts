import type { Message } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import { createHttpModelClient } from "../src/client.js";
import { encodeResponsesHistory } from "../src/codecs/openai-responses.js";
import { sameModelId } from "../src/model-id.js";
import { deepseekProvider } from "../src/providers/deepseek.js";
import type { NormalizedRequest, StreamEvent } from "../src/types.js";

// P06-T04: parsers record the clean (wire) model id on reasoning blocks, and
// encoders compare clean ids, so reasoning is replayed to the same model.
// DeepSeek: "the reasoning_content must be fully passed back to the API in all
// subsequent requests" when tools are used
// (https://api-docs.deepseek.com/guides/thinking_mode).

const tools: NormalizedRequest["tools"] = [
  {
    name: "read_file",
    description: "Read a file",
    inputSchema: { type: "object", properties: { path: { type: "string" } } },
  },
];

function request(messages: Message[]): NormalizedRequest {
  return {
    model: {
      id: "deepseek/deepseek-reasoner",
      name: "DeepSeek Reasoner",
      provider: "deepseek",
      family: "openai-chat",
      contextWindow: 128000,
      maxOutput: 8192,
      caps: { tools: true, parallelTools: true, reasoning: true },
    },
    system: [],
    messages,
    tools,
    toolChoice: "auto",
    maxOutputTokens: 1024,
    metadata: { sessionId: "s1", agentId: "main", role: "main" },
  };
}

const firstTurn = [
  'data: {"id":"c1","model":"deepseek-reasoner","choices":[{"index":0,"delta":{"role":"assistant","reasoning_content":"I should read index.ts"}}]}\n\n',
  'data: {"id":"c1","model":"deepseek-reasoner","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"read_file","arguments":"{\\"path\\":\\"index.ts\\"}"}}]}}]}\n\n',
  'data: {"id":"c1","model":"deepseek-reasoner","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n',
  "data: [DONE]\n\n",
].join("");

const secondTurn =
  'data: {"id":"c2","model":"deepseek-reasoner","choices":[{"index":0,"delta":{"content":"done"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';

describe("reasoning replay uses the clean model id (P06-T04)", () => {
  it("DeepSeek reasoning_content from a prefixed model ref is replayed with tools", async () => {
    const bodies: Record<string, unknown>[] = [];
    const fetchFn: typeof fetch = async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(bodies.length === 1 ? firstTurn : secondTurn, { status: 200 });
    };
    const client = createHttpModelClient({
      resolvedProvider: { def: deepseekProvider, apiKey: "sk-test", headers: {} },
      fetchFn,
    });

    const user: Message = { id: "u1", role: "user", content: [{ type: "text", text: "go" }] };
    const events: StreamEvent[] = [];
    for await (const e of client.stream(request([user]))) events.push(e);
    const end = events.find((e): e is Extract<StreamEvent, { type: "end" }> => e.type === "end");
    expect(end).toBeDefined();
    const assistant = end?.message as Message;
    const reasoning = assistant.content.find((b) => b.type === "reasoning");
    expect(reasoning).toMatchObject({ model: "deepseek-reasoner" });

    const toolResult: Message = {
      id: "t1",
      role: "tool",
      content: [
        { type: "tool_result", toolCallId: "call_1", name: "read_file", ok: true, content: "x" },
      ],
    };
    for await (const _ of client.stream(request([user, assistant, toolResult]))) {
      // drain
    }

    expect(bodies[1]?.model).toBe("deepseek-reasoner");
    const wire = bodies[1]?.messages as Array<Record<string, unknown>>;
    const wireAssistant = wire.find((m) => m.role === "assistant");
    expect(wireAssistant?.reasoning_content).toBe("I should read index.ts");
    expect(wireAssistant?.tool_calls).toHaveLength(1);
  });

  it("encoders still match reasoning saved with a prefixed id", () => {
    expect(sameModelId("deepseek/deepseek-reasoner", "deepseek-reasoner")).toBe(true);
    expect(sameModelId("openrouter/anthropic/claude-x", "anthropic/claude-x")).toBe(true);
    expect(sameModelId("gpt-5", "gpt-5-mini")).toBe(false);
    expect(sameModelId("openai/gpt-5", "azure/gpt-5")).toBe(false);

    const items = encodeResponsesHistory(
      [
        {
          id: "a1",
          role: "assistant",
          content: [
            {
              type: "reasoning",
              text: "s",
              opaque: "enc",
              provider: "openai",
              model: "openai/gpt-5",
            },
          ],
        },
      ],
      { ...request([]).model, id: "gpt-5", provider: "openai" },
    );
    expect(items.some((i) => (i as { type?: string }).type === "reasoning")).toBe(true);
  });
});
