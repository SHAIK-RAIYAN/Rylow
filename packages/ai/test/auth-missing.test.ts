import * as os from "node:os";
import * as path from "node:path";
import { isRylowError } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CredentialManager } from "../src/auth/credentials.js";
import { MockKeyringAdapter } from "../src/auth/keyring.js";
import { createAutoModelClient } from "../src/client.js";
import { classifyProviderError } from "../src/error-taxonomy.js";
import { ProviderRegistry } from "../src/registry.js";
import type { NormalizedRequest } from "../src/types.js";

function request(modelId: string): NormalizedRequest {
  return {
    model: {
      id: modelId,
      name: modelId,
      provider: "openai",
      family: "openai-chat",
      contextWindow: 128000,
      maxOutput: 8192,
      caps: { tools: true, parallelTools: true, reasoning: false },
    },
    system: [{ text: "sys" }],
    messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
    tools: [],
    toolChoice: "none",
    maxOutputTokens: 1024,
    metadata: { sessionId: "s", agentId: "main", role: "main" },
  };
}

describe("missing credentials (P03-T02)", () => {
  beforeEach(() => {
    vi.stubEnv("OPENAI_API_KEY", "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("throws PROVIDER_AUTH_MISSING instead of yielding an assistant answer", async () => {
    const registry = new ProviderRegistry({
      credentialManager: new CredentialManager({
        credentialsPath: path.join(os.tmpdir(), `rylow-none-${Date.now()}`, "credentials.json"),
        keyring: Object.assign(new MockKeyringAdapter(), { isMockAvailable: false }),
      }),
    });
    const fetchFn = vi.fn();
    const client = createAutoModelClient({ registry, fetchFn: fetchFn as unknown as typeof fetch });

    const events: unknown[] = [];
    let caught: unknown;
    try {
      for await (const ev of client.stream(request("openai/gpt-5.3-codex"))) events.push(ev);
    } catch (err) {
      caught = err;
    }

    expect(events).toEqual([]);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(isRylowError(caught)).toBe(true);
    const classified = classifyProviderError(caught, { provider: "openai" });
    expect(classified.code).toBe("PROVIDER_AUTH_MISSING");
    expect(classified.class).toBe("auth");
    expect(classified.retryable).toBe(false);
    expect(classified.userMessage).toBe(
      'No API key for openai. Run "rylow auth login openai" or set OPENAI_API_KEY.',
    );
  });
});
