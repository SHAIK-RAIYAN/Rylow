import { describe, expect, it } from "vitest";
import { verifyApiKey } from "../src/auth/verify.js";
import { openaiProvider } from "../src/providers/openai.js";
import { openrouterProvider } from "../src/providers/openrouter.js";

describe("verifyApiKey", () => {
  const record = () => {
    const urls: string[] = [];
    const fetchFn: typeof fetch = async (input) => {
      urls.push(typeof input === "string" ? input : (input as Request).url);
      return new Response("{}", { status: 200 });
    };
    return { urls, fetchFn };
  };

  it("checks OpenRouter keys at /key, which rejects bad keys", async () => {
    const { urls, fetchFn } = record();
    await verifyApiKey(openrouterProvider, "k", fetchFn);
    expect(urls[0]).toMatch(/\/key$/);
  });

  it("keeps /models for other providers", async () => {
    const { urls, fetchFn } = record();
    await verifyApiKey(openaiProvider, "k", fetchFn);
    expect(urls[0]).toMatch(/\/models$/);
  });
});

describe("sameModelId with providers", () => {
  it("the same model name on another provider is not the same model", async () => {
    const { sameModelId } = await import("../src/model-id.js");
    expect(sameModelId("gpt-x", "openai/gpt-x", "openai", "openai")).toBe(true);
    expect(sameModelId("gpt-x", "openai/gpt-x", "openai", "openrouter")).toBe(false);
    expect(sameModelId("gpt-x", "gpt-x")).toBe(true);
    expect(sameModelId("gpt-x", "gpt-x", undefined, "openrouter")).toBe(true);
  });
});
