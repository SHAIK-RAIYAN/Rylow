import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CredentialManager } from "../src/auth/credentials.js";
import { createAutoModelClient } from "../src/client.js";
import { ProviderRegistry } from "../src/registry.js";
import { CalibrationStore, countPromptTokens } from "../src/token-count.js";
import type { ModelClient, NormalizedRequest } from "../src/types.js";

const req = (id = "google/gemini-3.8-flash", family = "google-genai"): NormalizedRequest =>
  ({
    model: {
      id,
      ref: id,
      name: id,
      provider: "google",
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
  }) as NormalizedRequest;

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "rylow-tc-"));

describe("gemini countTokens", () => {
  it("posts a generateContentRequest to :countTokens and reads totalTokens", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchFn: typeof fetch = async (input, init) => {
      calls.push({
        url: typeof input === "string" ? input : (input as Request).url,
        body: JSON.parse(String(init?.body)),
      });
      return new Response(JSON.stringify({ totalTokens: 77 }), { status: 200 });
    };
    const reg = new ProviderRegistry({
      credentialManager: new CredentialManager({
        credentialsPath: path.join(tmp(), "credentials.json"),
        keyring: {
          isAvailable: async () => false,
          getPassword: async () => null,
          setPassword: async () => {},
          deletePassword: async () => false,
        },
      }),
    });
    const orig = reg.resolveProviderAsync.bind(reg);
    reg.resolveProviderAsync = (id: string) => orig(id, "g-key");
    const client = createAutoModelClient({ registry: reg, fetchFn });
    expect(await client.countTokens?.(req())).toBe(77);
    expect(calls[0]?.url).toMatch(/models\/gemini-3\.8-flash:countTokens$/);
    expect(calls[0]?.body.generateContentRequest).toMatchObject({
      model: "models/gemini-3.8-flash",
    });
  });
});

describe("CalibrationStore", () => {
  it("learns a factor per model, persists it and clamps it", () => {
    const file = path.join(tmp(), "cache", "calibration.json");
    const a = new CalibrationStore(file);
    expect(a.get("openai/gpt-x")).toBe(1);
    const f = a.update("openai/gpt-x", 1000, 1300);
    expect(f).toBeCloseTo(1.06, 5);
    a.save();
    expect(new CalibrationStore(file).get("openai/gpt-x")).toBeCloseTo(1.06, 5);
    for (let i = 0; i < 100; i++) a.update("m", 100, 10_000);
    expect(a.get("m")).toBe(2);
    expect(a.update("m", 0, 50)).toBe(2); // bad input changes nothing
  });

  it("survives a corrupt or missing file", () => {
    const dir = tmp();
    const file = path.join(dir, "calibration.json");
    fs.writeFileSync(file, "{not json");
    expect(new CalibrationStore(file).get("x")).toBe(1);
    expect(new CalibrationStore(path.join(dir, "none.json")).get("x")).toBe(1);
  });
});

describe("countPromptTokens", () => {
  it("uses the provider count when there is one and feeds the calibration", async () => {
    const store = new CalibrationStore(path.join(tmp(), "c.json"));
    const client: ModelClient = { stream: async function* () {}, countTokens: async () => 2000 };
    const r = await countPromptTokens(client, req(), () => 1000, store);
    expect(r).toEqual({ tokens: 2000, exact: true });
    expect(store.get("google/gemini-3.8-flash")).toBeGreaterThan(1);
  });

  it("falls back to the calibrated estimate when the provider has no endpoint or fails", async () => {
    const store = new CalibrationStore(path.join(tmp(), "c.json"));
    store.update("google/gemini-3.8-flash", 1000, 1500);
    const none: ModelClient = { stream: async function* () {} };
    const failing: ModelClient = {
      stream: async function* () {},
      countTokens: async () => {
        throw new Error("down");
      },
    };
    const expected = Math.ceil(1000 * store.get("google/gemini-3.8-flash"));
    expect(await countPromptTokens(none, req(), () => 1000, store)).toEqual({
      tokens: expected,
      exact: false,
    });
    expect(await countPromptTokens(failing, req(), () => 1000, store)).toEqual({
      tokens: expected,
      exact: false,
    });
  });
});
