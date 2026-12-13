import { describe, expect, it } from "vitest";
import { createHttpModelClient } from "../../src/client.js";
import { anthropicProvider } from "../../src/providers/anthropic.js";
import type { ModelInfo, NormalizedRequest, StreamEvent } from "../../src/types.js";

function createMockResponse(body: string, status = 200, statusText = "OK"): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(body));
      controller.close();
    },
  });

  return new Response(stream, {
    status,
    statusText,
    headers: { "Content-Type": "text/event-stream" },
  });
}

describe("Anthropic Provider (M3-T04)", () => {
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
    },
  };

  const dummyReq: NormalizedRequest = {
    model,
    system: [{ text: "You are Claude", cacheHint: true }],
    messages: [
      {
        id: "msg_1",
        role: "user",
        content: [{ type: "text", text: "Hello Claude" }],
      },
    ],
    tools: [],
    toolChoice: "auto",
    maxOutputTokens: 1024,
    metadata: { sessionId: "s1", agentId: "main", role: "main" },
  };

  it("configures anthropicProvider strictly for API keys with NO OAuth code path", () => {
    expect(anthropicProvider.id).toBe("anthropic");
    expect(anthropicProvider.family).toBe("anthropic-messages");
    expect(anthropicProvider.baseUrl).toBe("https://api.anthropic.com/v1");
    expect(anthropicProvider.authType).toBe("header");
    expect(anthropicProvider.authHeader).toBe("x-api-key");
    expect(anthropicProvider.apiKeyEnv).toBe("ANTHROPIC_API_KEY");
    expect(anthropicProvider.defaultModel).toBe("claude-sonnet-5-5");

    // Security invariant: No OAuth configuration for Anthropic (AUTH_AND_CREDENTIALS)
    const providerAny = anthropicProvider as unknown as Record<string, unknown>;
    expect(providerAny.oauth).toBeUndefined();
    expect(providerAny.subscriptionLogin).toBeUndefined();
  });

  it("streams requests to /messages with x-api-key, anthropic-version, and no obsolete prompt-caching beta header", async () => {
    const requestedUrls: string[] = [];
    const requestHeaders: Record<string, string>[] = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : (input as Request).url;
      requestedUrls.push(url);
      requestHeaders.push((init?.headers as Record<string, string>) ?? {});

      const sseBody = [
        'event: message_start\ndata: {"type": "message_start", "message": {"id": "msg_ant_1", "model": "claude-3-5-sonnet", "usage": {"input_tokens": 120, "cache_read_input_tokens": 80}}}\n\n',
        'event: content_block_start\ndata: {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}}\n\n',
        'event: content_block_delta\ndata: {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "Hello from Claude!"}}\n\n',
        'event: content_block_stop\ndata: {"type": "content_block_stop", "index": 0}\n\n',
        'event: message_delta\ndata: {"type": "message_delta", "delta": {"stop_reason": "end_turn"}, "usage": {"output_tokens": 10}}\n\n',
        'event: message_stop\ndata: {"type": "message_stop"}\n\n',
      ].join("");

      return createMockResponse(sseBody, 200);
    };

    const client = createHttpModelClient({
      resolvedProvider: {
        def: anthropicProvider,
        apiKey: "sk-ant-api-key-test",
        headers: {},
      },
      fetchFn: mockFetch,
    });

    const events: StreamEvent[] = [];
    for await (const evt of client.stream(dummyReq)) {
      events.push(evt);
    }

    expect(requestedUrls).toEqual(["https://api.anthropic.com/v1/messages"]);
    expect(requestHeaders[0]?.["x-api-key"]).toBe("sk-ant-api-key-test");
    expect(requestHeaders[0]?.["anthropic-version"]).toBe("2023-06-01");
    // P06-T05: prompt caching is GA; the obsolete beta header is not sent.
    expect(requestHeaders[0]?.["anthropic-beta"]).toBeUndefined();
    expect(requestHeaders[0]?.["User-Agent"]).toMatch(/^rylow\//);

    const textDeltas = events.filter(
      (e): e is Extract<StreamEvent, { type: "text.delta" }> => e.type === "text.delta",
    );
    expect(textDeltas).toHaveLength(1);
    expect(textDeltas[0]?.text).toBe("Hello from Claude!");

    const usage = events.find(
      (e): e is Extract<StreamEvent, { type: "usage" }> => e.type === "usage",
    );
    expect(usage).toBeDefined();
    expect(usage?.usage.inputTokens).toBe(120);
    expect(usage?.usage.cacheReadTokens).toBe(80);
    expect(usage?.usage.outputTokens).toBe(10);

    const endEvent = events.find(
      (e): e is Extract<StreamEvent, { type: "end" }> => e.type === "end",
    );
    expect(endEvent).toBeDefined();
    expect(endEvent?.stopReason).toBe("end_turn");
  });

  it("handles HTTP error responses from Anthropic API", async () => {
    const mockFetch: typeof fetch = async () => {
      return new Response(
        JSON.stringify({
          error: {
            type: "authentication_error",
            message: "invalid x-api-key",
          },
        }),
        {
          status: 401,
          statusText: "Unauthorized",
          headers: { "Content-Type": "application/json" },
        },
      );
    };

    const client = createHttpModelClient({
      resolvedProvider: {
        def: anthropicProvider,
        apiKey: "bad-key",
        headers: {},
      },
      fetchFn: mockFetch,
    });

    await expect(async () => {
      for await (const _ of client.stream(dummyReq)) {
        // consume
      }
    }).rejects.toThrow();
  });
});
