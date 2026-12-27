import { ModelCatalog, ProviderRegistry } from "@rylow/ai";
import { describe, expect, it } from "vitest";
import {
  effortPickerItems,
  localOllamaItems,
  modelListLines,
  modelPickerItems,
  providerPickerItems,
} from "../src/interactive/model-picker.js";

const RETIRED = /gpt-4o|o3-mini|claude-3|grok-2\b|gemini-2\.[05]|deepseek-reasoner|deepseek-chat/;

describe("model pickers derive from the catalog (P06-T09)", () => {
  const registry = new ProviderRegistry();
  const catalog = new ModelCatalog({ registry });

  it("/model items are catalog refs only, with no retired models", () => {
    const items = modelPickerItems(catalog, registry, { hasKey: () => false });
    expect(items.length).toBeGreaterThan(10);
    for (const item of items) {
      expect(catalog.getModel(item.id), item.id).toBeDefined();
      expect(item.id).not.toMatch(RETIRED);
    }
    // Every hosted provider's recommended model is offered and marked.
    const rec = items.find((i) => i.id === catalog.defaultFor("anthropic"));
    expect(rec?.badge).toContain("recommended");
  });

  it("marks the current model and env-ready providers", () => {
    const items = modelPickerItems(catalog, registry, {
      current: "openai/gpt-6.2-sol",
      hasKey: (id) => id === "openai",
    });
    const cur = items.find((i) => i.id === "openai/gpt-6.2-sol");
    expect(cur?.badge).toContain("★ current");
    expect(cur?.badge).toContain("ready");
    expect(items.find((i) => i.id === "google/gemini-3.8-flash")?.badge).not.toContain("ready");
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
