import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CredentialManager } from "../src/auth/credentials.js";
import type { KeyringAdapter } from "../src/auth/keyring.js";
import { createAutoModelClient } from "../src/client.js";
import { ProviderRegistry } from "../src/registry.js";
import type { ModelInfo, NormalizedRequest } from "../src/types.js";

const noKeyring: KeyringAdapter = {
  isAvailable: async () => false,
  getPassword: async () => null,
  setPassword: async () => {},
  deletePassword: async () => false,
};

function req(id: string, family: ModelInfo["family"]): NormalizedRequest {
  return {
    model: {
      id,
      name: id,
      provider: "x",
      family,
      contextWindow: 1000,
      maxOutput: 100,
      caps: { tools: true, parallelTools: false, reasoning: false },
    },
    system: [{ text: "be brief" }],
    messages: [{ id: "m", role: "user", content: [{ type: "text", text: "hi" }] }],
    tools: [],
    toolChoice: "none",
    maxOutputTokens: 100,
    metadata: { sessionId: "s", agentId: "main", role: "main" },
  };
}

describe("countTokens", () => {
  const registry = () => {
    const reg = new ProviderRegistry({
      credentialManager: new CredentialManager({
        credentialsPath: path.join(os.tmpdir(), "rylow-ct", "credentials.json"),
        keyring: noKeyring,
      }),
    });
    const orig = reg.resolveProviderAsync.bind(reg);
    reg.resolveProviderAsync = (id: string) => orig(id, "sk-test");
    return reg;
  };

  it("asks Anthropic's free count endpoint with the request body minus stream and max_tokens", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchFn: typeof fetch = async (input, init) => {
      calls.push({
        url: typeof input === "string" ? input : (input as Request).url,
        body: JSON.parse(String(init?.body)),
      });
      return new Response(JSON.stringify({ input_tokens: 42 }), { status: 200 });
    };
    const client = createAutoModelClient({ registry: registry(), fetchFn });
    const n = await client.countTokens?.(req("anthropic/claude-opus-5-5", "anthropic-messages"));
    expect(n).toBe(42);
    expect(calls[0]?.url).toMatch(/\/messages\/count_tokens$/);
    expect(calls[0]?.body.model).toBe("claude-opus-5-5");
    expect(calls[0]?.body).not.toHaveProperty("stream");
    expect(calls[0]?.body).not.toHaveProperty("max_tokens");
    expect(calls[0]?.body.messages).toBeTruthy();
  });

  it("is unavailable for providers without an endpoint", async () => {
    const client = createAutoModelClient({
      registry: registry(),
      fetchFn: (async () => new Response("{}")) as typeof fetch,
    });
    await expect(
      client.countTokens?.(req("openai/gpt-6.2-sol", "openai-responses")),
    ).rejects.toMatchObject({ code: "UNAVAILABLE" });
  });
});
