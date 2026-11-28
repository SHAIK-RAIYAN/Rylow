import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CredentialManager, MockKeyringAdapter } from "../src/auth/index.js";
import { createAutoModelClient } from "../src/client.js";
import { ProviderRegistry } from "../src/registry.js";
import type { StreamEvent } from "../src/types.js";

describe("Stored Credentials at Runtime (P00-T03)", () => {
  const prevOpenAiKey = process.env.OPENAI_API_KEY;
  let tmpDir: string | undefined;

  afterEach(() => {
    if (prevOpenAiKey !== undefined) {
      process.env.OPENAI_API_KEY = prevOpenAiKey;
    } else {
      delete process.env.OPENAI_API_KEY;
    }
    if (tmpDir) {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup failure
      }
      tmpDir = undefined;
    }
  });

  it("loads stored credentials asynchronously when env vars are unset", async () => {
    delete process.env.OPENAI_API_KEY;

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-client-cred-"));
    const credManager = new CredentialManager({
      rylowHome: tmpDir,
      keyring: new MockKeyringAdapter(),
    });
    await credManager.store("openai", "sk-test");

    const registry = new ProviderRegistry({ credentialManager: credManager });

    let capturedAuthHeader: string | undefined;
    const fakeFetch: typeof fetch = async (_url, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      capturedAuthHeader = headers.Authorization ?? headers.authorization;

      const ssePayload = [
        `data: ${JSON.stringify({ type: "response.output_text.delta", delta: "ok" })}`,
        "",
        `data: ${JSON.stringify({
          type: "response.completed",
          response: { id: "resp_1", model: "gpt-4o", status: "completed" },
        })}`,
        "",
      ].join("\n");

      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(ssePayload));
          controller.close();
        },
      });

      return new Response(body, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    };

    const client = createAutoModelClient({ registry, fetchFn: fakeFetch });
    const events: StreamEvent[] = [];

    for await (const ev of client.stream({
      model: {
        id: "openai/gpt-4o",
        name: "GPT-4o",
        provider: "openai",
        family: "openai-responses",
        contextWindow: 128000,
        maxOutput: 16384,
        caps: { tools: true, parallelTools: true, reasoning: false },
      },
      system: [],
      messages: [{ id: "m1", role: "user", content: [{ type: "text", text: "hi" }] }],
      tools: [],
      toolChoice: "auto",
      maxOutputTokens: 256,
      metadata: { sessionId: "s1", agentId: "a1", role: "main" },
    })) {
      events.push(ev);
    }

    expect(capturedAuthHeader).toBe("Bearer sk-test");
    const combinedText = events
      .filter((e): e is Extract<StreamEvent, { type: "text.delta" }> => e.type === "text.delta")
      .map((e) => e.text)
      .join("");
    expect(combinedText).toBe("ok");
    expect(combinedText).not.toContain("No credentials");
  });

  it("throws RylowError PROVIDER_AUTH_MISSING instead of fake success when key is missing", async () => {
    delete process.env.OPENAI_API_KEY;
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-client-missing-cred-"));
    const credManager = new CredentialManager({
      rylowHome: tmpDir,
      keyring: new MockKeyringAdapter(),
    });
    const registry = new ProviderRegistry({ credentialManager: credManager });
    const client = createAutoModelClient({ registry });

    await expect(async () => {
      for await (const _ of client.stream({
        model: {
          id: "openai/gpt-4o",
          name: "GPT-4o",
          provider: "openai",
          family: "openai-responses",
          contextWindow: 128000,
          maxOutput: 16384,
          caps: { tools: true, parallelTools: true, reasoning: false },
        },
        system: [],
        messages: [{ id: "m1", role: "user", content: [{ type: "text", text: "hi" }] }],
        tools: [],
        toolChoice: "auto",
        maxOutputTokens: 256,
        metadata: { sessionId: "s1", agentId: "a1", role: "main" },
      })) {
        // consumes stream
      }
    }).rejects.toMatchObject({
      code: "PROVIDER_AUTH_MISSING",
      class: "auth",
      retryable: false,
    });
  });
});
