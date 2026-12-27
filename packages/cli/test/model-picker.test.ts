import { ModelCatalog, ProviderRegistry } from "@rylow/ai";
import { describe, expect, it } from "vitest";
import {
  buildModelPicker,
  CONNECT_OPENROUTER_ID,
  effortPickerItems,
  formatPriceShort,
  formatWindow,
  localOllamaItems,
  modelListLines,
  providerPickerItems,
} from "../src/interactive/model-picker.js";

const RETIRED = /gpt-4o|o3-mini|claude-3|grok-2\b|gemini-2\.[05]|deepseek-reasoner|deepseek-chat/;

describe("model pickers derive from the catalog (P06-T09)", () => {
  const registry = new ProviderRegistry();
  const catalog = new ModelCatalog({ registry });

  it("/model items are catalog refs only, with no retired models", () => {
    const items = buildModelPicker({ catalog, registry, ready: new Set() });
    expect(items.length).toBeGreaterThan(10);
    for (const item of items) {
      if (item.id === CONNECT_OPENROUTER_ID) continue;
      expect(catalog.getModel(item.id), item.id).toBeDefined();
      expect(item.id).not.toMatch(RETIRED);
    }
  });

  it("marks the current model and puts connected providers under Ready", () => {
    const items = buildModelPicker({
      catalog,
      registry,
      current: "openai/gpt-6.2-sol",
      ready: new Set(["openai"]),
    });
    const cur = items.find((i) => i.id === "openai/gpt-6.2-sol");
    expect(cur?.badge).toBe("current");
    expect(cur?.group).toBe("Recent");
    const other = items.find((i) => i.id.startsWith("openai/") && i.id !== cur?.id);
    expect(other?.group).toBe("Ready");
    expect(items.find((i) => i.id.startsWith("anthropic/"))?.group).toBe("Not connected");
  });

  it("plain /model list and /login providers carry no retired ids", () => {
    const lines = modelListLines(catalog, registry).join("\n");
    expect(lines).not.toMatch(RETIRED);
    expect(lines).toContain(catalog.defaultFor("google"));

    const providers = providerPickerItems(catalog, registry, () => false);
    expect(providers.map((p) => p.id)).toContain("moonshot");
    expect(providers.map((p) => p.id)).not.toContain("gemini");
    expect(providers.map((p) => p.id)).not.toContain("ollama");
    expect(providers.find((p) => p.id === "openai")?.description).toBe("Default: gpt-6.2-sol");
  });

  it("effort items come from the model's catalog mapping, default first", () => {
    const opus = effortPickerItems(catalog.getModel("anthropic/claude-opus-5-5"));
    expect(opus[0]?.id).toBe("medium");
    expect(opus.map((i) => i.id)).toEqual(["medium", "low", "high", "max"]);

    const none = effortPickerItems(catalog.getModel("openai/gpt-6.2-sol"));
    expect(none.map((i) => i.id)).toEqual(["default"]);
  });

  it("effort items describe the trade-off, not the raw API parameter (UX-COPY-14)", () => {
    const opus = effortPickerItems(catalog.getModel("anthropic/claude-opus-5-5"));
    const byId = Object.fromEntries(opus.map((i) => [i.id, i.description ?? ""]));
    expect(byId.low).toMatch(/faster|cheaper/i);
    expect(byId.max).toMatch(/slow|thorough/i);
    for (const i of opus) expect(i.description).not.toMatch(/=|Sends|effort_|reasoning_/);
  });

  it("lists installed Ollama models from /api/tags", async () => {
    const fetchFn = (async () =>
      new Response(JSON.stringify({ models: [{ name: "qwen3:8b" }] }))) as unknown as typeof fetch;
    const items = await localOllamaItems(registry, fetchFn);
    expect(items.map((i) => i.id)).toEqual(["ollama/qwen3:8b"]);

    const down = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    expect(await localOllamaItems(registry, down)).toEqual([]);
  });
});

const local = (id: string, extra: object = {}) => ({
  id,
  ref: `ollama/${id}`,
  embedding: false,
  ...extra,
});
const ollama = (models: ReturnType<typeof local>[]) => ({
  providerId: "ollama",
  name: "Ollama",
  baseUrl: "http://localhost:11434/v1",
  models,
});

describe("model picker v2 (UX2-P05)", () => {
  const registry = new ProviderRegistry();
  const catalog = new ModelCatalog({ registry });
  const text = (i: {
    label: string;
    description?: string | undefined;
    warn?: string | undefined;
  }) => [i.label, i.description, i.warn].filter(Boolean).join(" | ");

  it("groups Recent, Ready, Free, Not connected, in that order, each model once", () => {
    const items = buildModelPicker({
      catalog,
      registry,
      current: "anthropic/claude-sonnet-5-5",
      recent: ["google/gemini-3.8-flash"],
      ready: new Set(["anthropic", "openai"]),
      local: [ollama([local("qwen3-coder:30b", { tools: true, contextWindow: 262144 })])],
    });
    const order: string[] = [];
    for (const i of items) if (i.group && order.at(-1) !== i.group) order.push(i.group);
    expect(order).toEqual(["Recent", "Ready", "Free", "Not connected"]);
    expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
    // Local first inside Ready.
    const ready = items.filter((i) => i.group === "Ready");
    expect(ready[0]?.id).toBe("ollama/qwen3-coder:30b");
    expect(items.filter((i) => i.group === "Recent").map((i) => i.id)).toEqual([
      "anthropic/claude-sonnet-5-5",
      "google/gemini-3.8-flash",
    ]);
  });

  it("rows are compact: name plus a dim '128k · free', '1M · $2/$10' or 'local'", () => {
    const items = buildModelPicker({
      catalog,
      registry,
      ready: new Set(["openai", "google"]),
      local: [ollama([local("qwen3:8b")])],
    });
    const row = (id: string) => items.find((i) => i.id === id);
    expect(row("ollama/qwen3:8b")?.description).toBe("local");
    const priced = row("openai/gpt-6.2-sol");
    expect(priced?.description).toMatch(/^[\d.]+[kM] · \$[\d.]+\/\$[\d.]+$/);
    expect(row("google/gemini-3.8-flash")?.description).toContain("free tier");
    for (const i of items) expect(text(i).length, i.id).toBeLessThan(60);
  });

  it("never lists embedding models and warns 'no tools' only when it is known", () => {
    const items = buildModelPicker({
      catalog,
      registry,
      ready: new Set(),
      local: [
        ollama([
          local("nomic-embed-text", { embedding: true }),
          local("llama3.2:1b", { tools: false }),
          local("qwen3:8b", { tools: true }),
          local("mystery:7b"),
        ]),
      ],
    });
    expect(items.some((i) => i.id.includes("nomic-embed"))).toBe(false);
    expect(items.find((i) => i.id === "ollama/llama3.2:1b")?.warn).toBe("no tools");
    expect(items.find((i) => i.id === "ollama/qwen3:8b")?.warn).toBeUndefined();
    expect(items.find((i) => i.id === "ollama/mystery:7b")?.warn).toBeUndefined();
  });

  it("free path: OpenRouter free models are listed, and a connect row shows until it is connected", () => {
    const free = [
      {
        id: "qwen/qwen3-coder:free",
        ref: "openrouter/qwen/qwen3-coder:free",
        contextWindow: 262144,
      },
    ];
    const before = buildModelPicker({ catalog, registry, ready: new Set(), openRouterFree: free });
    expect(before.some((i) => i.id === CONNECT_OPENROUTER_ID)).toBe(true);
    const row = before.find((i) => i.id === "openrouter/qwen/qwen3-coder:free");
    expect(row?.group).toBe("Free");
    expect(row?.description).toBe("256k · free · connect");

    const after = buildModelPicker({
      catalog,
      registry,
      ready: new Set(["openrouter"]),
      openRouterFree: free,
    });
    expect(after.some((i) => i.id === CONNECT_OPENROUTER_ID)).toBe(false);
    expect(after.find((i) => i.id === "openrouter/qwen/qwen3-coder:free")?.description).toBe(
      "256k · free",
    );
  });

  it("can be limited to one provider", () => {
    const items = buildModelPicker({
      catalog,
      registry,
      ready: new Set(["anthropic"]),
      provider: "anthropic",
    });
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((i) => i.id.startsWith("anthropic/"))).toBe(true);
  });

  it("formats windows and prices the way people say them", () => {
    expect(formatWindow(131072)).toBe("128k");
    expect(formatWindow(200000)).toBe("200k");
    expect(formatWindow(1048576)).toBe("1M");
    expect(formatWindow(1000000)).toBe("1M");
    expect(formatWindow(undefined)).toBeUndefined();
    expect(
      formatPriceShort({
        pricing: { currency: "USD", inputPerM: 2, outputPerM: 10, asOf: "x", source: "x" },
      }),
    ).toBe("$2/$10");
    expect(
      formatPriceShort({
        pricing: { currency: "USD", inputPerM: 0.33, outputPerM: 0.71, asOf: "x", source: "x" },
      }),
    ).toBe("$0.33/$0.71");
  });
});
