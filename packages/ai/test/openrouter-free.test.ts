import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  cachedOpenRouterFreeModels,
  fetchOpenRouterKeyInfo,
  filterFreeToolModels,
  findOpenRouterFree,
  formatKeyQuota,
  listOpenRouterFreeModels,
} from "../src/openrouter-free.js";

const BODY = {
  data: [
    {
      id: "qwen/qwen3-coder:free",
      name: "Qwen3 Coder",
      context_length: 262144,
      pricing: { prompt: "0", completion: "0" },
      supported_parameters: ["tools", "temperature"],
    },
    {
      id: "meta/llama-3.3-70b:free",
      context_length: 131072,
      pricing: { prompt: "0", completion: "0" },
      supported_parameters: ["temperature"],
    },
    {
      id: "vendor/free-text:free",
      context_length: 8192,
      pricing: { prompt: "0", completion: "0" },
      supported_parameters: ["tools"],
    },
    {
      id: "anthropic/claude-sonnet-5.5",
      context_length: 200000,
      pricing: { prompt: "0.000003", completion: "0.000015" },
      supported_parameters: ["tools"],
    },
    {
      id: "vendor/carefree-pro",
      context_length: 100000,
      pricing: { prompt: "0.000001", completion: "0.000002" },
      supported_parameters: ["tools"],
    },
  ],
};

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-orfree-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("OpenRouter free path (UX2-P03)", () => {
  it("keeps only free AND tool-capable models, biggest context first", () => {
    const models = filterFreeToolModels(BODY);
    expect(models.map((m) => m.ref)).toEqual([
      "openrouter/qwen/qwen3-coder:free",
      "openrouter/vendor/free-text:free",
    ]);
    expect(models[0]?.contextWindow).toBe(262144);
  });

  it("fetches the live list, caches it, and serves the cache while fresh", async () => {
    const cachePath = path.join(dir, "c.json");
    let calls = 0;
    const fetchFn = (async () => {
      calls++;
      return new Response(JSON.stringify(BODY));
    }) as typeof fetch;
    const first = await listOpenRouterFreeModels({ fetchFn, cachePath, now: () => 1000 });
    expect(first.fromCache).toBe(false);
    const second = await listOpenRouterFreeModels({ fetchFn, cachePath, now: () => 2000 });
    expect(second.fromCache).toBe(true);
    expect(calls).toBe(1);
    expect(cachedOpenRouterFreeModels(cachePath)).toHaveLength(2);
    expect(findOpenRouterFree("openrouter/qwen/qwen3-coder:free", cachePath)?.contextWindow).toBe(
      262144,
    );
    // Stale cache is refreshed; force always refreshes.
    await listOpenRouterFreeModels({ fetchFn, cachePath, now: () => 1000 + 7 * 3600 * 1000 });
    expect(calls).toBe(2);
    await listOpenRouterFreeModels({ fetchFn, cachePath, force: true, now: () => 3000 });
    expect(calls).toBe(3);
  });

  it("falls back to the stale cache and reports the error when offline", async () => {
    const cachePath = path.join(dir, "c.json");
    await listOpenRouterFreeModels({
      fetchFn: (async () => new Response(JSON.stringify(BODY))) as typeof fetch,
      cachePath,
      now: () => 0,
    });
    const r = await listOpenRouterFreeModels({
      fetchFn: (async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch,
      cachePath,
      now: () => 99 * 3600 * 1000,
    });
    expect(r.models).toHaveLength(2);
    expect(r.error).toContain("fetch failed");
  });

  it("reads key info and formats only what the API returned", async () => {
    const fetchFn = (async (_u: string | URL | Request, init?: RequestInit) => {
      expect(((init?.headers ?? {}) as Record<string, string>).Authorization).toBe(
        "Bearer sk-or-test",
      );
      return new Response(
        JSON.stringify({
          data: { label: "k", is_free_tier: true, usage: 0.5, limit: 5, limit_remaining: 4.5 },
        }),
      );
    }) as typeof fetch;
    const info = await fetchOpenRouterKeyInfo({ apiKey: "sk-or-test", fetchFn });
    expect(info).toMatchObject({ isFreeTier: true, usage: 0.5, limit: 5, limitRemaining: 4.5 });
    expect(formatKeyQuota(info)).toBe("$4.50 left");
    expect(formatKeyQuota({ isFreeTier: true })).toBeUndefined();
    expect(formatKeyQuota(undefined)).toBeUndefined();
  });

  it("returns undefined for key info on a failed call", async () => {
    const fetchFn = (async () => new Response("no", { status: 401 })) as typeof fetch;
    expect(await fetchOpenRouterKeyInfo({ apiKey: "x", fetchFn })).toBeUndefined();
  });
});
