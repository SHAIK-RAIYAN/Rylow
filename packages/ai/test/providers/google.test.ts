import { describe, expect, it } from "vitest";
import { createHttpModelClient } from "../../src/client.js";
import {
  checkDataPolicyConsent,
  computeNoteHash,
  GEMINI_FREE_TIER_DATA_POLICY_NOTE,
  recordDataPolicyConsent,
} from "../../src/privacy-gate.js";
import { googleProvider } from "../../src/providers/google.js";
import { ProviderRegistry } from "../../src/registry.js";
import type { NormalizedRequest, StreamEvent } from "../../src/types.js";

describe("Google (Gemini) Provider & Free-Tier Policy Gate (M3-T06)", () => {
  const dummyRequest: NormalizedRequest = {
    model: {
      id: "gemini-2.0-flash",
      name: "Gemini 2.0 Flash",
      provider: "google",
      family: "google-genai",
      contextWindow: 1048576,
      maxOutput: 8192,
      caps: {
        tools: true,
        parallelTools: true,
        reasoning: true,
      },
    },
    system: [{ text: "You are an assistant." }],
    messages: [
      {
        id: "m1",
        role: "user",
        content: [{ type: "text", text: "Hello Gemini!" }],
        createdAt: 1000,
      },
    ],
    tools: [],
    toolChoice: "auto",
    maxOutputTokens: 1024,
    metadata: { sessionId: "s1", agentId: "main", role: "main" },
  };

  it("configures googleProvider with free tier, API key auth, and dataPolicyNote", () => {
    expect(googleProvider.id).toBe("google");
    expect(googleProvider.family).toBe("google-genai");
    expect(googleProvider.baseUrl).toBe("https://generativelanguage.googleapis.com/v1beta");
    expect(googleProvider.authType).toBe("header");
    expect(googleProvider.authHeader).toBe("x-goog-api-key");
    expect(googleProvider.apiKeyEnv).toBe("GEMINI_API_KEY");
    expect(googleProvider.defaultModel).toBe("gemini-2.0-flash");
    expect(googleProvider.tier).toBe("free");
    expect(googleProvider.dataPolicyNote).toBe(GEMINI_FREE_TIER_DATA_POLICY_NOTE);
    expect(googleProvider.docUrl).toBe("https://ai.google.dev/gemini-api/terms");
  });

  it("is registered by default in ProviderRegistry", () => {
    const registry = new ProviderRegistry();
    const resolved = registry.get("google");
    expect(resolved).toBeDefined();
    expect(resolved?.id).toBe("google");
    expect(resolved?.family).toBe("google-genai");
  });

  it("streams requests to :streamGenerateContent?alt=sse with x-goog-api-key and honest User-Agent", async () => {
    const requestedUrls: string[] = [];
    const requestHeaders: Record<string, string>[] = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : (input as Request).url;
      requestedUrls.push(url);
      requestHeaders.push((init?.headers as Record<string, string>) ?? {});

      const sseBody = [
        'data: {"candidates":[{"content":{"parts":[{"text":"Response from Gemini"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":50,"candidatesTokenCount":10}}\n\n',
        "data: [DONE]\n\n",
      ].join("");

      return new Response(sseBody, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    };

    const client = createHttpModelClient({
      resolvedProvider: {
        def: googleProvider,
        apiKey: "test-gemini-key",
        headers: {},
      },
      fetchFn: mockFetch,
    });

    const events: StreamEvent[] = [];
    for await (const evt of client.stream(dummyRequest)) {
      events.push(evt);
    }

    expect(requestedUrls).toHaveLength(1);
    expect(requestedUrls[0]).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:streamGenerateContent?alt=sse",
    );

    expect(requestHeaders[0]?.["x-goog-api-key"]).toBe("test-gemini-key");
    expect(requestHeaders[0]?.["User-Agent"]).toMatch(/^rylow\//);

    const textDeltas = events.filter(
      (e): e is Extract<StreamEvent, { type: "text.delta" }> => e.type === "text.delta",
    );
    expect(textDeltas).toHaveLength(1);
    expect(textDeltas[0]?.text).toBe("Response from Gemini");

    const endEvent = events.find(
      (e): e is Extract<StreamEvent, { type: "end" }> => e.type === "end",
    );
    expect(endEvent).toBeDefined();
    expect(endEvent?.stopReason).toBe("end_turn");
  });

  describe("Free-tier Data Policy Consent Gate", () => {
    const projectId = "proj_test_123";

    it("blocks first send when unacknowledged and returns PROVIDER_POLICY_UNACKNOWLEDGED error", () => {
      const result = checkDataPolicyConsent({
        provider: googleProvider,
        projectId,
        userSettings: {},
      });

      expect(result.allowed).toBe(false);
      expect(result.requiresAcknowledgement).toBe(true);
      expect(result.note).toBe(GEMINI_FREE_TIER_DATA_POLICY_NOTE);
      expect(result.settingsKey).toBe(`privacy.acknowledged.google.${projectId}`);
      expect(result.error).toBeDefined();
      expect(result.error?.code).toBe("PROVIDER_POLICY_UNACKNOWLEDGED");
      expect(result.error?.class).toBe("privacy");
      expect(result.error?.retryable).toBe(false);
    });

    it("allows when user has acknowledged the policy note in settings", () => {
      const noteHash = computeNoteHash(GEMINI_FREE_TIER_DATA_POLICY_NOTE);
      const userSettings = {
        [`privacy.acknowledged.google.${projectId}`]: {
          at: new Date().toISOString(),
          noteHash,
        },
      };

      const result = checkDataPolicyConsent({
        provider: googleProvider,
        projectId,
        userSettings,
      });

      expect(result.allowed).toBe(true);
      expect(result.error).toBeUndefined();
    });

    it("detects note hash mismatch when provider note changes and blocks until re-acknowledged", () => {
      const outdatedSettings = {
        [`privacy.acknowledged.google.${projectId}`]: {
          at: new Date().toISOString(),
          noteHash: "outdated_hash_1234",
        },
      };

      const result = checkDataPolicyConsent({
        provider: googleProvider,
        projectId,
        userSettings: outdatedSettings,
      });

      expect(result.allowed).toBe(false);
      expect(result.requiresAcknowledgement).toBe(true);
      expect(result.error?.code).toBe("PROVIDER_POLICY_UNACKNOWLEDGED");
    });

    it("allows immediately when acceptFreeTierTerms CLI flag is passed", () => {
      const result = checkDataPolicyConsent({
        provider: googleProvider,
        projectId,
        userSettings: {},
        acceptFreeTierTerms: true,
      });

      expect(result.allowed).toBe(true);
      expect(result.error).toBeUndefined();
    });

    it("allows immediately when active tier is paid", () => {
      const result = checkDataPolicyConsent({
        provider: googleProvider,
        projectId,
        tier: "paid",
        userSettings: {},
      });

      expect(result.allowed).toBe(true);
      expect(result.error).toBeUndefined();
    });

    it("records consent in user settings with timestamp and note hash", () => {
      const initialSettings = { "theme.name": "dark" };
      const updated = recordDataPolicyConsent(
        initialSettings,
        "google",
        projectId,
        GEMINI_FREE_TIER_DATA_POLICY_NOTE,
      );

      const record = updated[`privacy.acknowledged.google.${projectId}`] as {
        at: string;
        noteHash: string;
      };
      expect(record).toBeDefined();
      expect(record.at).toBeDefined();
      expect(record.noteHash).toBe(computeNoteHash(GEMINI_FREE_TIER_DATA_POLICY_NOTE));
      expect(updated["theme.name"]).toBe("dark");
    });
  });
});
