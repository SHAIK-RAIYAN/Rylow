import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CredentialManager } from "../src/auth/credentials.js";
import { MockKeyringAdapter } from "../src/auth/keyring.js";
import { ModelCatalog } from "../src/catalog/index.js";
import {
  anthropicLister,
  geminiLister,
  ollamaContextLength,
  ollamaLister,
  openAICompatibleLister,
} from "../src/discovery.js";
import { ProviderRegistry } from "../src/registry.js";

type Call = { url: string; init?: RequestInit | undefined };

function fixtureFetch(routes: Record<string, unknown>, calls: Call[] = []): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const key = Object.keys(routes).find((k) => url.includes(k));
    if (!key) return new Response("not found", { status: 404 });
    return new Response(JSON.stringify(routes[key]), { status: 200 });
  }) as typeof fetch;
}

describe("model discovery listers (P06-T10)", () => {
  it("OpenAI-compatible /v1/models maps to discovered entries", async () => {
    const calls: Call[] = [];
    const fetchFn = fixtureFetch(
      {
        "/v1/models": {
          object: "list",
          data: [
            { id: "gpt-6.2-sol", object: "model", owned_by: "openai" },
            { id: "gpt-6-luna", object: "model", owned_by: "openai" },
          ],
        },
      },
      calls,
    );
    const models = await openAICompatibleLister("openai")(fetchFn, "https://api.openai.com/v1", {
      Authorization: "Bearer sk-test",
    });
    expect(models.map((m) => m.ref)).toEqual(["openai/gpt-6.2-sol", "openai/gpt-6-luna"]);
    expect(models.every((m) => m.evidence === "discovered" && m.source === "live")).toBe(true);
    expect(calls[0]?.url).toBe("https://api.openai.com/v1/models");
    expect((calls[0]?.init?.headers as Record<string, string> | undefined)?.Authorization).toBe(
      "Bearer sk-test",
    );
  });

  it("OpenRouter extras: context_length and per-token pricing", async () => {
    const fetchFn = fixtureFetch({
      "/models": {
        data: [
          {
            id: "anthropic/claude-sonnet-5.5",
            context_length: 1000000,
            pricing: { prompt: "0.000002", completion: "0.00001" },
          },
        ],
      },
    });
    const [m] = await openAICompatibleLister("openrouter")(
      fetchFn,
      "https://openrouter.ai/api/v1",
      {},
    );
    expect(m?.ref).toBe("openrouter/anthropic/claude-sonnet-5.5");
    expect(m?.contextWindow).toBe(1000000);
    expect(m?.pricing?.inputPerM).toBe(2);
    expect(m?.pricing?.outputPerM).toBe(10);
  });

  it("Anthropic sends anthropic-version and reads max_input_tokens / max_tokens", async () => {
    const calls: Call[] = [];
    const fetchFn = fixtureFetch(
      {
        "/v1/models": {
          data: [{ id: "claude-opus-5-5", max_input_tokens: 1000000, max_tokens: 128000 }],
          has_more: false,
        },
      },
      calls,
    );
    const [m] = await anthropicLister("anthropic")(fetchFn, "https://api.anthropic.com/v1", {
      "x-api-key": "k",
    });
    expect(m?.ref).toBe("anthropic/claude-opus-5-5");
    expect(m?.contextWindow).toBe(1000000);
    expect(m?.maxOutput).toBe(128000);
    const headers = calls[0]?.init?.headers as Record<string, string>;
    expect(headers["anthropic-version"]).toBe("2023-06-01");
    expect(headers["x-api-key"]).toBe("k");
  });

  it("Gemini keeps generateContent models with token limits", async () => {
    const fetchFn = fixtureFetch({
      "/v1beta/models": {
        models: [
          {
            name: "models/gemini-3.8-flash",
            inputTokenLimit: 1048576,
            outputTokenLimit: 65536,
            supportedGenerationMethods: ["generateContent", "countTokens"],
          },
          { name: "models/text-embedding-9", supportedGenerationMethods: ["embedContent"] },
        ],
      },
    });
    const models = await geminiLister("google")(
      fetchFn,
      "https://generativelanguage.googleapis.com/v1beta",
      {},
    );
    expect(models.map((m) => m.ref)).toEqual(["google/gemini-3.8-flash"]);
    expect(models[0]?.contextWindow).toBe(1048576);
    expect(models[0]?.maxOutput).toBe(65536);
  });

  it("Ollama reads the real context length from /api/show", async () => {
    expect(ollamaContextLength({ model_info: { "qwen2.context_length": 32768 } })).toBe(32768);
    expect(
      ollamaContextLength({
        model_info: { "general.architecture": "llama", "llama.context_length": 8192 },
      }),
    ).toBe(8192);

    const fetchFn = fixtureFetch({
      "/api/tags": { models: [{ name: "qwen2.5-coder:7b" }] },
      "/api/show": { model_info: { "qwen2.context_length": 32768 } },
    });
    const [m] = await ollamaLister(fetchFn, "http://localhost:11434/v1", {});
    expect(m?.ref).toBe("ollama/qwen2.5-coder:7b");
    expect(m?.contextWindow).toBe(32768);
    expect(m?.pricing?.inputPerM).toBe(0);
  });
});

describe("ModelCatalog.refresh + cache (P06-T10)", () => {
  let tmp: string;
  let registry: ProviderRegistry;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-discovery-"));
    registry = new ProviderRegistry({
      credentialManager: new CredentialManager({
        keyring: new MockKeyringAdapter(),
        credentialsPath: path.join(tmp, "credentials.json"),
      }),
    });
    vi.stubEnv("OPENAI_API_KEY", "sk-test-discovery");
    vi.stubEnv("ANTHROPIC_API_KEY", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("refresh saves discovered models to the cache; a new catalog loads them", async () => {
    const cachePath = path.join(tmp, "cache", "catalog.json");
    const fetchFn = fixtureFetch({
      "api.openai.com/v1/models": { data: [{ id: "gpt-6.2-sol" }, { id: "gpt-6.9-preview" }] },
    });
    const catalog = new ModelCatalog({ registry, cachePath });
    const res = await catalog.refresh("openai", { force: true, fetchFn });
    expect(res.refreshed).toEqual(["openai"]);
    expect(res.failed).toEqual([]);

    // A discovered id the seed does not know becomes a catalog entry.
    expect(catalog.getModel("openai/gpt-6.9-preview")?.evidence).toBe("discovered");
    // Seed models the endpoint did not list are marked not-listed.
    expect(catalog.getModel("openai/gpt-6.3-astra")?.availability).toBe("not-listed");
    // A listed seed model keeps its verified data.
    expect(catalog.getModel("openai/gpt-6.2-sol")?.evidence).toBe("verified");

    const reloaded = new ModelCatalog({ registry, cachePath, loadCache: true });
    expect(reloaded.getModel("openai/gpt-6.9-preview")?.evidence).toBe("discovered");
    expect(reloaded.pickerModels("openai").map((m) => m.ref)).toContain("openai/gpt-6.9-preview");

    const plain = new ModelCatalog({ registry, cachePath });
    expect(plain.getModel("openai/gpt-6.9-preview")).toBeUndefined();
  });

  it("reports failures and skips providers without a credential", async () => {
    const cachePath = path.join(tmp, "catalog.json");
    const fetchFn = (async () => new Response("unauthorized", { status: 401 })) as typeof fetch;
    const catalog = new ModelCatalog({ registry, cachePath });

    const failed = await catalog.refresh("openai", { force: true, fetchFn });
    expect(failed.refreshed).toEqual([]);
    expect(failed.failed[0]?.provider).toBe("openai");
    expect(failed.failed[0]?.error).toContain("401");

    const skipped = await catalog.refresh("anthropic", { force: true, fetchFn });
    expect(skipped.skipped).toEqual(["anthropic"]);
  });
});
