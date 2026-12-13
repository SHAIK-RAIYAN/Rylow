import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CredentialManager } from "../src/auth/credentials.js";
import type { KeyringAdapter } from "../src/auth/keyring.js";
import { createAutoModelClient } from "../src/client.js";
import { ProviderRegistry } from "../src/registry.js";
import type { ModelInfo, NormalizedRequest, StreamEvent } from "../src/types.js";

/** In-memory keyring that reports itself unavailable so the file store is used. */
const unavailableKeyring: KeyringAdapter = {
  isAvailable: async () => false,
  getPassword: async () => null,
  setPassword: async () => {
    throw new Error("unavailable");
  },
  deletePassword: async () => false,
};

function sseResponse(body: string): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(body));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

const model: ModelInfo = {
  id: "openai/gpt-4o",
  name: "GPT-4o",
  provider: "openai",
  family: "openai-responses",
  contextWindow: 128000,
  maxOutput: 4096,
  caps: { tools: true, parallelTools: true, reasoning: true },
};

const req: NormalizedRequest = {
  model,
  system: [],
  messages: [{ id: "msg_1", role: "user", content: [{ type: "text", text: "hi" }] }],
  tools: [],
  toolChoice: "auto",
  maxOutputTokens: 64,
  metadata: { sessionId: "s1", agentId: "main", role: "main" },
};

describe("createAutoModelClient uses stored credentials (P00-T03)", () => {
  let tmpDir: string;
  const savedEnv: Record<string, string | undefined> = {};
  const envVars = ["OPENAI_API_KEY"];

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-stored-cred-"));
    for (const v of envVars) {
      savedEnv[v] = process.env[v];
      delete process.env[v];
    }
  });

  afterEach(() => {
    for (const v of envVars) {
      if (savedEnv[v] === undefined) delete process.env[v];
      else process.env[v] = savedEnv[v];
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("sends the key saved in the credentials file when no env var is set", async () => {
    const credentialManager = new CredentialManager({
      credentialsPath: path.join(tmpDir, "credentials.json"),
      keyring: unavailableKeyring,
    });
    const stored = await credentialManager.store("openai", "sk-test", { preferFile: true });
    expect(stored.source).toBe("file");
    expect(process.env.OPENAI_API_KEY).toBeUndefined();

    const registry = new ProviderRegistry({ credentialManager });
    const seenHeaders: Record<string, string>[] = [];
    const fetchFn: typeof fetch = async (_input, init) => {
      seenHeaders.push({ ...((init?.headers as Record<string, string>) ?? {}) });
      return sseResponse(
        [
          'event: response.output_item.added\ndata: {"output_index": 0, "item": {"id": "m1", "type": "message", "role": "assistant"}}\n\n',
          'event: response.output_text.delta\ndata: {"output_index": 0, "delta": "ok"}\n\n',
          'event: response.completed\ndata: {"response": {"id": "r1", "status": "completed", "usage": {"input_tokens": 1, "output_tokens": 1}}}\n\n',
          "data: [DONE]\n\n",
        ].join(""),
      );
    };

    const client = createAutoModelClient({ registry, fetchFn });
    const events: StreamEvent[] = [];
    for await (const ev of client.stream(req)) events.push(ev);

    expect(seenHeaders.length).toBeGreaterThan(0);
    expect(seenHeaders[0]?.Authorization).toBe("Bearer sk-test");
    const text = events
      .filter((e): e is Extract<StreamEvent, { type: "text.delta" }> => e.type === "text.delta")
      .map((e) => e.text)
      .join("");
    expect(text).not.toContain("No credentials");
    expect(text).toContain("ok");
  });
});
