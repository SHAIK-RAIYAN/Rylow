import * as os from "node:os";
import * as path from "node:path";
import type { CanonicalMessage } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import { CredentialManager } from "../src/auth/credentials.js";
import { MockKeyringAdapter } from "../src/auth/keyring.js";
import { createAutoModelClient } from "../src/client.js";
import { alnum9Id, convertHistory, remapToolCallIdsAlnum9 } from "../src/convert.js";
import { repairRequestOn400 } from "../src/error-taxonomy.js";
import { ProviderRegistry } from "../src/registry.js";
import { SSEParser } from "../src/sse.js";
import type { NormalizedRequest } from "../src/types.js";

function req(id: string, extra: Partial<NormalizedRequest> = {}): NormalizedRequest {
  return {
    model: {
      id,
      name: id,
      provider: "",
      family: "openai-chat",
      contextWindow: 128000,
      maxOutput: 1000,
      caps: { tools: true, parallelTools: true, reasoning: false },
    },
    system: [],
    messages: [{ id: "u", role: "user", content: [{ type: "text", text: "hi" }] }],
    tools: [],
    toolChoice: "auto",
    maxOutputTokens: 100,
    metadata: { sessionId: "s", agentId: "main", role: "main" },
    ...extra,
  };
}

function keyedRegistry(): ProviderRegistry {
  const registry = new ProviderRegistry({
    credentialManager: new CredentialManager({
      keyring: Object.assign(new MockKeyringAdapter(), { isMockAvailable: false }),
      credentialsPath: path.join(os.tmpdir(), `rylow-p06t15-${Date.now()}.json`),
    }),
  });
  const orig = registry.resolveProviderAsync.bind(registry);
  registry.resolveProviderAsync = (id: string) => orig(id, "test-key-1234567890");
  return registry;
}

const OK_SSE =
  'data: {"id":"1","choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';

describe("P06-T15 small fixes", () => {
  it("convertHistory never mutates the session's text block", () => {
    const text = { type: "text" as const, text: "Hash computed" };
    const messages: CanonicalMessage[] = [
      {
        role: "assistant",
        content: [
          { type: "reasoning", text: "thought", opaque: "sig", provider: "anthropic" },
          text,
        ],
      },
    ];
    const res = convertHistory(messages, {
      sourceModel: "anthropic/claude-sonnet-5-5",
      sourceProvider: "anthropic",
      targetModel: "openai/gpt-6.2-sol",
      targetProvider: "openai",
    });
    expect(text.text).toBe("Hash computed");
    const out = res.messages[0]?.content.find((b) => b.type === "text");
    expect(out?.type === "text" && out.text).toContain("[prior reasoning summary: thought]");
  });

  it("a 400 mentioning 'stop' only strips stop when the request sent one", () => {
    const err = new Error("Invalid value: 'stop' must be ... (unsupported)");
    const without = repairRequestOn400(req("m"), err);
    expect(without.strippedParam).not.toBe("stop");
    const withStop = repairRequestOn400(req("m", { stop: ["END"] }), err);
    expect(withStop.repaired).toBe(true);
    expect(withStop.strippedParam).toBe("stop");
  });

  it("SSE parser handles one large chunk with many events", () => {
    const n = 20000;
    const chunk = Array.from({ length: n }, (_, i) => `data: {"i":${i}}\r\n\r\n`).join("");
    const parser = new SSEParser();
    const t0 = Date.now();
    const msgs = parser.feed(chunk);
    expect(msgs.length).toBe(n);
    expect(msgs[n - 1]?.data).toBe(`{"i":${n - 1}}`);
    // Linear parsing: well under the quadratic-slicing regime.
    expect(Date.now() - t0).toBeLessThan(2000);
    // Partial line is kept for the next chunk.
    expect(parser.feed("data: par")).toEqual([]);
    expect(parser.feed("tial\n\n")[0]?.data).toBe("partial");
  });

  it("bare ids resolve through the catalog before prefix heuristics", async () => {
    const cases: Array<[string, string]> = [
      ["gpt-6.2-sol", "api.openai.com"],
      ["o4-mini", "api.openai.com"],
      ["codex-mini", "api.openai.com"],
      ["kimi-k3.1-pro", "api.moonshot.ai"],
      ["glm-5.4", "api.z.ai"],
    ];
    for (const [id, host] of cases) {
      const urls: string[] = [];
      const fetchFn = (async (u: string) => {
        urls.push(String(u));
        return new Response(OK_SSE);
      }) as unknown as typeof fetch;
      const client = createAutoModelClient({ registry: keyedRegistry(), fetchFn });
      try {
        for await (const _ of client.stream(req(id))) {
          // drain
        }
      } catch {
        // Responses-family streams may reject the chat fixture; only the URL matters.
      }
      expect(urls[0], id).toContain(host);
    }
  });

  it("Mistral: tool-call ids become 9 alphanumeric chars, pairs stay matched", async () => {
    const id = alnum9Id("call_9f8e7d6c5b4a");
    expect(id).toMatch(/^[a-zA-Z0-9]{9}$/);
    expect(alnum9Id("call_9f8e7d6c5b4a")).toBe(id);
    expect(alnum9Id("Ab3Cd5Ef7")).toBe("Ab3Cd5Ef7");

    const history: CanonicalMessage[] = [
      {
        role: "assistant",
        content: [
          { type: "tool_call", id: "toolu_01ABCDEFG", name: "read_file", args: {} },
          { type: "tool_call", id: "call_x", name: "grep", args: {} },
        ],
      },
      {
        role: "tool",
        content: [
          { type: "tool_result", toolCallId: "toolu_01ABCDEFG", content: "a" },
          { type: "tool_result", toolCallId: "call_x", content: "b" },
        ],
      },
    ];
    const remapped = remapToolCallIdsAlnum9(history);
    const calls = remapped[0]?.content.flatMap((b) => (b.type === "tool_call" ? [b.id] : [])) ?? [];
    const results =
      remapped[1]?.content.flatMap((b) => (b.type === "tool_result" ? [b.toolCallId] : [])) ?? [];
    expect(calls.every((c) => /^[a-zA-Z0-9]{9}$/.test(c))).toBe(true);
    expect(results).toEqual(calls);
    expect(history[0]?.content[0]).toMatchObject({ id: "toolu_01ABCDEFG" }); // not mutated

    // The request sent to Mistral carries the remapped ids.
    const bodies: Array<{ messages: Array<Record<string, unknown>> }> = [];
    const fetchFn = (async (_u: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(OK_SSE);
    }) as unknown as typeof fetch;
    const client = createAutoModelClient({ registry: keyedRegistry(), fetchFn });
    for await (const _ of client.stream(
      req("mistral/mistral-large-latest", {
        messages: [
          { id: "u", role: "user", content: [{ type: "text", text: "go" }] },
          ...history.map((m, i) => ({ ...m, id: `m${i}` })),
        ] as NormalizedRequest["messages"],
      }),
    )) {
      // drain
    }
    const wire = JSON.stringify(bodies[0]?.messages);
    expect(wire).not.toContain("toolu_01ABCDEFG");
    expect(wire).not.toContain('"call_x"');
    expect(wire).toContain(`"${calls[0]}"`);
  });
});
