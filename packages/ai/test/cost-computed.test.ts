import * as os from "node:os";
import * as path from "node:path";
import { normalizeModelInfo } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import { CredentialManager } from "../src/auth/credentials.js";
import { MockKeyringAdapter } from "../src/auth/keyring.js";
import { ModelCatalog } from "../src/catalog/index.js";
import { createAutoModelClient } from "../src/client.js";
import { calculateTokenCost, priceUsage } from "../src/meter.js";
import { ProviderRegistry } from "../src/registry.js";
import type { NormalizedRequest, StreamEvent } from "../src/types.js";

const priced = (inputPerM: number, outputPerM: number, extra: Record<string, unknown> = {}) =>
  normalizeModelInfo({
    ref: "test/model",
    pricing: {
      currency: "USD",
      inputPerM,
      outputPerM,
      asOf: "2026-12-13",
      source: "test",
      ...extra,
    },
  });

describe("cost is computed (P06-T13)", () => {
  it("1M input + 1M output on a $2/$10 model costs $12.00", () => {
    const r = calculateTokenCost(priced(2, 10), { input: 1_000_000, output: 1_000_000 });
    expect(r.costUsd).toBe(12);
    expect(r.costSource).toBe("catalog");
  });

  it("OpenAI/Gemini input includes cached tokens: cache reads are priced once, at the cached rate", () => {
    const model = priced(2, 10, { cachedInputPerM: 0.1 });
    const usage = { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 400_000 };
    // 600k uncached at $2 + 400k cached at $0.10 = $1.24
    expect(priceUsage(model, usage, "openai-responses").costUsd).toBe(1.24);
    expect(priceUsage(model, usage, "google-genai").costUsd).toBe(1.24);
    // Anthropic input already excludes cache reads: 1M at $2 + 400k at $0.10
    expect(priceUsage(model, usage, "anthropic-messages").costUsd).toBe(2.04);
  });

  it("Anthropic cache writes are priced at the cache-write rate", () => {
    const model = priced(4, 20, { cachedInputPerM: 0.2, cacheWritePerM: 5 });
    const r = priceUsage(
      model,
      { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 1_000_000 },
      "anthropic-messages",
    );
    expect(r.costUsd).toBe(5);
  });

  it("a long-context tier re-prices the whole request", () => {
    // OpenAI-style: above 272K input the whole request uses the tier rates.
    const model = priced(2, 10, {
      cachedInputPerM: 0.1,
      tiers: [{ aboveInputTokens: 272000, inputPerM: 4, outputPerM: 15, cachedInputPerM: 0.2 }],
    });
    const r = calculateTokenCost(model, { input: 300_000, output: 100_000 });
    expect(r.costUsd).toBe(1.2 + 1.5);
  });

  it("an unpriced model yields costUsd undefined, never $0", () => {
    const r = priceUsage(
      normalizeModelInfo({ ref: "x/y" }),
      { inputTokens: 10, outputTokens: 10 },
      "openai-chat",
    );
    expect(r.costUsd).toBeUndefined();
    expect(r.costSource).toBe("unknown");
    const local = priceUsage(
      normalizeModelInfo({ provider: "ollama", id: "qwen3" }),
      { inputTokens: 10, outputTokens: 10 },
      "openai-chat",
    );
    expect(local.costUsd).toBe(0);
  });

  it("the auto client attaches the catalog cost to usage events", async () => {
    const registry = new ProviderRegistry({
      credentialManager: new CredentialManager({
        keyring: Object.assign(new MockKeyringAdapter(), { isMockAvailable: false }),
        credentialsPath: path.join(os.tmpdir(), `rylow-cost-${Date.now()}.json`),
      }),
    });
    const orig = registry.resolveProviderAsync.bind(registry);
    registry.resolveProviderAsync = (id: string) => orig(id, "sk-test-cost");
    const sse = [
      'data: {"id":"1","choices":[{"delta":{"content":"hi"},"finish_reason":"stop"}]}',
      'data: {"id":"1","choices":[],"usage":{"prompt_tokens":1000000,"completion_tokens":1000000}}',
      "data: [DONE]",
      "",
    ].join("\n\n");
    const fetchFn = (async () => new Response(sse)) as unknown as typeof fetch;
    const catalog = new ModelCatalog({ registry });
    const client = createAutoModelClient({ registry, catalog, fetchFn });
    const req: NormalizedRequest = {
      model: {
        id: "deepseek/deepseek-v4-pro",
        name: "v4",
        provider: "deepseek",
        family: "openai-chat",
        contextWindow: 1000000,
        maxOutput: 1000,
        caps: { tools: false, parallelTools: false, reasoning: false },
      },
      system: [],
      messages: [{ id: "u", role: "user", content: [{ type: "text", text: "hi" }] }],
      tools: [],
      toolChoice: "auto",
      maxOutputTokens: 100,
      metadata: { sessionId: "s", agentId: "main", role: "main" },
    };
    const events: StreamEvent[] = [];
    for await (const ev of client.stream(req)) events.push(ev);
    const usage = events.find((e) => e.type === "usage");
    const entry = catalog.getModel("deepseek/deepseek-v4-pro");
    const expected = (entry?.pricing?.inputPerM ?? 0) + (entry?.pricing?.outputPerM ?? 0);
    expect(usage?.type === "usage" && usage.usage.costUsd).toBeCloseTo(expected, 6);
    expect(usage?.type === "usage" && usage.usage.costSource).toBe("catalog");
  });
});
