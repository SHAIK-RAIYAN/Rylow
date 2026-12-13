import { describe, expect, it } from "vitest";
import { createHttpModelClient } from "../../src/client.js";
import { openaiProvider } from "../../src/providers/openai.js";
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

describe("OpenAI Provider on Responses with Chat Fallback (M3-T02)", () => {
  const model: ModelInfo = {
    id: "gpt-4o",
    name: "GPT-4o",
    provider: "openai",
    family: "openai-responses",
    contextWindow: 128000,
    maxOutput: 4096,
    caps: {
      tools: true,
      parallelTools: true,
      reasoning: true,
    },
  };

  const dummyReq: NormalizedRequest = {
    model,
    system: [],
    messages: [
      {
        id: "msg_1",
        role: "user",
        content: [{ type: "text", text: "Hello OpenAI" }],
      },
    ],
    tools: [],
    toolChoice: "auto",
    maxOutputTokens: 1024,
    metadata: { sessionId: "s1", agentId: "main", role: "main" },
  };

  it("configures openaiProvider with Responses family and chat fallback", () => {
    expect(openaiProvider.id).toBe("openai");
    expect(openaiProvider.family).toBe("openai-responses");
    expect(openaiProvider.fallbackFamily).toBe("openai-chat");
    expect(openaiProvider.baseUrl).toBe("https://api.openai.com/v1");
    expect(openaiProvider.authType).toBe("bearer");
    expect(openaiProvider.apiKeyEnv).toBe("OPENAI_API_KEY");
    expect(openaiProvider.defaultModel).toBe("gpt-6.2-sol");
  });

  it("routes requests to /responses by default with Bearer auth and Rylow User-Agent", async () => {
    const requestedUrls: string[] = [];
    const requestHeaders: Record<string, string>[] = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : (input as Request).url;
      requestedUrls.push(url);
      requestHeaders.push((init?.headers as Record<string, string>) ?? {});

      const sseBody = [
        'event: response.output_item.added\ndata: {"output_index": 0, "item": {"id": "m1", "type": "message", "role": "assistant"}}\n\n',
        'event: response.output_text.delta\ndata: {"output_index": 0, "delta": "Hello from Responses API!"}\n\n',
        'event: response.completed\ndata: {"response": {"id": "r1", "status": "completed", "usage": {"input_tokens": 10, "output_tokens": 5}}}\n\n',
        "data: [DONE]\n\n",
      ].join("");

      return createMockResponse(sseBody, 200);
    };

    const client = createHttpModelClient({
      resolvedProvider: {
        def: openaiProvider,
        apiKey: "sk-mock-key-12345",
        headers: {},
      },
      fetchFn: mockFetch,
    });

    const events: StreamEvent[] = [];
    for await (const evt of client.stream(dummyReq)) {
      events.push(evt);
    }

    expect(requestedUrls).toEqual(["https://api.openai.com/v1/responses"]);
    expect(requestHeaders[0]?.Authorization).toBe("Bearer sk-mock-key-12345");
    expect(requestHeaders[0]?.["User-Agent"]).toMatch(/^rylow\//);

    const textDeltas = events.filter(
      (e): e is Extract<StreamEvent, { type: "text.delta" }> => e.type === "text.delta",
    );
    expect(textDeltas).toHaveLength(1);
    expect(textDeltas[0]?.text).toBe("Hello from Responses API!");

    const endEvent = events.find(
      (e): e is Extract<StreamEvent, { type: "end" }> => e.type === "end",
    );
    expect(endEvent).toBeDefined();
    expect(endEvent?.stopReason).toBe("end_turn");
  });

  it("falls back to /chat/completions when /responses returns 404", async () => {
    const requestedUrls: string[] = [];
    const fallbacks: Array<{ from: string; to: string; reason: string }> = [];

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : (input as Request).url;
      requestedUrls.push(url);

      if (url.endsWith("/responses")) {
        // Return 404 Not Found for Responses endpoint
        return new Response(JSON.stringify({ error: { message: "Endpoint not found" } }), {
          status: 404,
          statusText: "Not Found",
          headers: { "Content-Type": "application/json" },
        });
      }

      if (url.endsWith("/chat/completions")) {
        // Return 200 OK for Chat Completions fallback
        const chatSse = [
          'data: {"id": "chatcmpl-1", "choices": [{"index": 0, "delta": {"content": "Hello from Chat Completions fallback!"}, "finish_reason": null}]}\n\n',
          'data: {"id": "chatcmpl-1", "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}], "usage": {"prompt_tokens": 12, "completion_tokens": 6}}\n\n',
          "data: [DONE]\n\n",
        ].join("");
        return createMockResponse(chatSse, 200);
      }

      return new Response("Unknown endpoint", { status: 400 });
    };

    const client = createHttpModelClient({
      resolvedProvider: {
        def: openaiProvider,
        apiKey: "sk-mock-fallback-key",
        headers: {},
      },
      fetchFn: mockFetch,
      onFallback: (from, to, reason) => {
        fallbacks.push({ from, to, reason });
      },
    });

    const events: StreamEvent[] = [];
    for await (const evt of client.stream(dummyReq)) {
      events.push(evt);
    }

    // Verified sequence of URLs requested
    expect(requestedUrls).toEqual([
      "https://api.openai.com/v1/responses",
      "https://api.openai.com/v1/chat/completions",
    ]);

    // Verified fallback callback was triggered
    expect(fallbacks).toHaveLength(1);
    expect(fallbacks[0]?.from).toBe("openai-responses");
    expect(fallbacks[0]?.to).toBe("openai-chat");
    expect(fallbacks[0]?.reason).toContain("Responses endpoint returned 404");

    // Verified stream succeeded through fallback
    const textDeltas = events.filter(
      (e): e is Extract<StreamEvent, { type: "text.delta" }> => e.type === "text.delta",
    );
    expect(textDeltas).toHaveLength(1);
    expect(textDeltas[0]?.text).toBe("Hello from Chat Completions fallback!");

    const endEvent = events.find(
      (e): e is Extract<StreamEvent, { type: "end" }> => e.type === "end",
    );
    expect(endEvent).toBeDefined();
    expect(endEvent?.stopReason).toBe("end_turn");
  });

  it("does NOT fall back on 401 authentication error and throws immediately", async () => {
    const requestedUrls: string[] = [];

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : (input as Request).url;
      requestedUrls.push(url);
      return new Response(JSON.stringify({ error: { message: "Invalid API key" } }), {
        status: 401,
        statusText: "Unauthorized",
        headers: { "Content-Type": "application/json" },
      });
    };

    const client = createHttpModelClient({
      resolvedProvider: {
        def: openaiProvider,
        apiKey: "invalid-key",
        headers: {},
      },
      fetchFn: mockFetch,
    });

    await expect(async () => {
      for await (const _ of client.stream(dummyReq)) {
        // consume
      }
    }).rejects.toThrow();

    // Verified it halted after the first request and did not attempt chat completions
    expect(requestedUrls).toEqual(["https://api.openai.com/v1/responses"]);
  });
});
