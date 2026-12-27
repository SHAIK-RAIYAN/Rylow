import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { normalizeModelInfo } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import { CredentialManager } from "../src/auth/credentials.js";
import type { KeyringAdapter } from "../src/auth/keyring.js";
import { ModelCatalog } from "../src/catalog/catalog.js";
import { createAutoModelClient } from "../src/client.js";
import { firstServedModel } from "../src/discovery.js";
import { createCustomProvider } from "../src/providers/custom.js";
import { ollamaProvider } from "../src/providers/ollama.js";
import { ProviderRegistry } from "../src/registry.js";
import type { ModelInfo, NormalizedRequest } from "../src/types.js";

const noKeyring: KeyringAdapter = {
  isAvailable: async () => false,
  getPassword: async () => null,
  setPassword: async () => {},
  deletePassword: async () => false,
};

describe("catalog discovery keeps seed capabilities", () => {
  const ref = "anthropic/claude-opus-5-5";

  it("live discovery does not wipe the seed's reasoning / vision flags", () => {
    const catalog = new ModelCatalog();
    const before = catalog.getModel(ref);
    expect(before?.caps.reasoning).toBeTruthy();
    catalog.applyLiveModels("anthropic", [
      normalizeModelInfo({ ref, provider: "anthropic", id: "claude-opus-5-5", contextWindow: 1 }),
    ]);
    const after = catalog.getModel(ref);
    expect(after?.caps.reasoning).toEqual(before?.caps.reasoning);
    expect(after?.caps.vision).toBe(before?.caps.vision);
    expect(after?.caps.promptCache).toBe(before?.caps.promptCache);
  });

  it("a stale cache does not hide seed models, a fresh one does", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-cat-"));
    const cachePath = path.join(dir, "catalog.json");
    const write = (fetchedAt: number) =>
      fs.writeFileSync(
        cachePath,
        JSON.stringify({ version: 1, providers: { anthropic: { fetchedAt, models: [] } } }),
      );
    write(Date.now() - 400 * 3600 * 1000);
    const stale = new ModelCatalog();
    stale.loadCacheSync(cachePath);
    expect(stale.getModel(ref)?.availability).not.toBe("not-listed");

    write(Date.now());
    const fresh = new ModelCatalog();
    fresh.loadCacheSync(cachePath);
    expect(fresh.getModel(ref)?.availability).toBe("not-listed");
  });

  it("a cache file without a providers object does not crash refresh", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-cat-"));
    const cachePath = path.join(dir, "catalog.json");
    fs.writeFileSync(cachePath, "{}");
    const catalog = new ModelCatalog();
    await expect(
      catalog.refresh("anthropic", {
        cachePath,
        offline: false,
        fetchFn: (async () => {
          throw new Error("offline");
        }) as typeof fetch,
      }),
    ).resolves.toBeTruthy();
  });
});

describe("createAutoModelClient routing and keyless providers", () => {
  function req(id: string): NormalizedRequest {
    const model: ModelInfo = {
      id,
      name: id,
      provider: "x",
      family: "openai-chat",
      contextWindow: 8000,
      maxOutput: 256,
      caps: { tools: false, parallelTools: false, reasoning: false },
    };
    return {
      model,
      system: [],
      messages: [{ id: "m", role: "user", content: [{ type: "text", text: "hi" }] }],
      tools: [],
      toolChoice: "auto",
      maxOutputTokens: 16,
      metadata: { sessionId: "s", agentId: "main", role: "main" },
    };
  }
  const sse =
    'data: {"id":"c1","choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';

  function registry() {
    const credentialManager = new CredentialManager({
      credentialsPath: path.join(os.tmpdir(), "rylow-none", "credentials.json"),
      keyring: noKeyring,
    });
    return new ProviderRegistry({ credentialManager });
  }

  it("a keyless custom provider (authType none) works without an API key", async () => {
    const reg = registry();
    reg.register(
      createCustomProvider({
        id: "mylan",
        baseUrl: "http://192.168.1.5:8000/v1",
        authType: "none",
      }),
    );
    const urls: string[] = [];
    const fetchFn: typeof fetch = async (input) => {
      urls.push(typeof input === "string" ? input : (input as Request).url);
      return new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    };
    const client = createAutoModelClient({ registry: reg, fetchFn });
    for await (const _ of client.stream(req("mylan/some-model"))) {
      // drain
    }
    expect(urls[0]).toContain("192.168.1.5");
  });

  it("routes an Ollama tag to the local server even when its name starts with a cloud prefix", async () => {
    const reg = registry();
    const urls: string[] = [];
    const fetchFn: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : (input as Request).url;
      urls.push(url);
      const nd =
        '{"message":{"role":"assistant","content":"ok"},"done":false}\n{"done":true,"done_reason":"stop","prompt_eval_count":3,"eval_count":1}\n';
      return new Response(nd, { status: 200 });
    };
    const client = createAutoModelClient({ registry: reg, fetchFn });
    for await (const _ of client.stream(req("qwen2.5-coder:7b"))) {
      // drain
    }
    expect(urls[0]).toContain("11434");
  });

  it("createCustomProvider keeps numCtx and other fields", () => {
    const def = createCustomProvider({ id: "c", baseUrl: "http://x/v1", numCtx: 4096 });
    expect(def.numCtx).toBe(4096);
  });
});

describe("firstServedModel for Ollama", () => {
  it("lists tags only: no /api/show round trip per model", async () => {
    const urls: string[] = [];
    const fetchFn: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : (input as Request).url;
      urls.push(url);
      return new Response(JSON.stringify({ models: [{ name: "a:1" }, { name: "b:2" }] }), {
        status: 200,
      });
    };
    const first = await firstServedModel(ollamaProvider, fetchFn, {});
    expect(first).toBe("a:1");
    expect(urls.every((u) => u.endsWith("/api/tags"))).toBe(true);
  });
});
