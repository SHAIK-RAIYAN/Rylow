import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  checkCatalogFreshness,
  ModelCatalog,
  SEED_CATALOG,
  SEED_CATALOG_DATE,
} from "../src/catalog/index.js";
import type { ModelInfo, SeedCatalog } from "../src/types.js";

describe("Model Catalog & Precedence (M3-T11 / MC-1, MC-2, MC-3)", () => {
  it("MC-1: Seed catalog validates against zod schema and freshness check", () => {
    expect(SEED_CATALOG.schemaVersion).toBe(1);
    expect(SEED_CATALOG.models.length).toBeGreaterThan(10);

    // Every entry records the day it was checked (the seed date).
    for (const m of SEED_CATALOG.models) {
      expect(m.ref).toMatch(/^[a-z0-9_-]+\/.+$/);
      expect(m.verifiedAt).toBe(SEED_CATALOG_DATE);
      expect(m.source).toBe("seed");
    }

    // Freshness check 5 days after the seed date (within 120 days)
    const seedTime = new Date(`${SEED_CATALOG_DATE}T00:00:00Z`).getTime();
    const freshCheck = checkCatalogFreshness(SEED_CATALOG, 120, new Date(seedTime + 5 * 86400000));
    expect(freshCheck.ok).toBe(true);
    expect(freshCheck.staleModels).toEqual([]);

    // Stale check after 150 days
    const staleCheck = checkCatalogFreshness(
      SEED_CATALOG,
      120,
      new Date(seedTime + 150 * 86400000),
    );
    expect(staleCheck.ok).toBe(false);
    expect(staleCheck.staleModels.length).toBe(SEED_CATALOG.models.length);
  });

  it("MC-2: Field-level merge precedence: user > live > remote > seed", () => {
    const catalog = new ModelCatalog();
    const ref = "anthropic/claude-opus-5-5";

    // 1. Initial seed state
    const seedModel = catalog.getModel(ref);
    expect(seedModel).toBeDefined();
    expect(seedModel?.source).toBe("seed");
    expect(seedModel?.pricing?.inputPerM).toBe(4.0);

    // 2. Remote catalog update (pricing change)
    const remoteCatalog: SeedCatalog = {
      schemaVersion: 1,
      generatedAt: "2026-11-20",
      models: [
        {
          ref,
          displayName: "Claude Opus 5.5 (Remote)",
          contextWindow: 1000000,
          maxOutput: 128000,
          caps: {
            tools: true,
            parallelTools: true,
            toolChoice: ["auto", "none"],
            forcedToolChoice: false,
            vision: true,
            jsonSchema: true,
            promptCache: "explicit",
            samplingParams: false,
            prefill: false,
            reasoning: null,
          },
          pricing: {
            currency: "USD",
            inputPerM: 3.5, // Remote lowered price
            outputPerM: 18.0,
            asOf: "2026-11-20",
            source: "https://anthropic.com/pricing",
          },
          freeTier: null,
          availability: "listed",
          evidence: "verified",
          verifiedAt: "2026-11-20",
          source: "remote",
        },
      ],
    };
    catalog.applyRemoteCatalog(remoteCatalog);

    let current = catalog.getModel(ref);
    expect(current?.source).toBe("remote");
    expect(current?.pricing?.inputPerM).toBe(3.5);

    // 3. Live discovery update (discovered capabilities)
    const liveModel: ModelInfo = {
      ref,
      displayName: "Claude Opus 5.5 (Live)",
      contextWindow: 1200000, // Live discovered larger context
      maxOutput: 150000,
      caps: {
        tools: true,
        parallelTools: true,
        toolChoice: ["auto", "none"],
        forcedToolChoice: false,
        vision: true,
        jsonSchema: true,
        promptCache: "explicit",
        samplingParams: false,
        prefill: false,
        reasoning: null,
      },
      pricing: null,
      freeTier: null,
      availability: "listed",
      evidence: "verified",
      verifiedAt: "2026-11-22",
      source: "live",
    };
    catalog.applyLiveModels("anthropic", [liveModel]);

    current = catalog.getModel(ref);
    expect(current?.source).toBe("live");
    expect(current?.contextWindow).toBe(1200000);
    expect(current?.maxOutput).toBe(150000);
    // Remote pricing is retained if live has null pricing
    expect(current?.pricing?.inputPerM).toBe(3.5);

    // 4. User override (highest precedence)
    catalog.setUserOverrides({
      [ref]: {
        displayName: "My Custom Opus",
        contextWindow: 200000, // User limits context
        source: "user",
      },
    });

    current = catalog.getModel(ref);
    expect(current?.source).toBe("user");
    expect(current?.displayName).toBe("My Custom Opus");
    expect(current?.contextWindow).toBe(200000); // User wins over live 1200000
    expect(current?.pricing?.inputPerM).toBe(3.5); // Still retains pricing
  });

  it("Availability marking: live discovery marks discovered as listed and unreturned as not-listed", () => {
    const catalog = new ModelCatalog();

    // Anthropic in seed has opus-5-5, sonnet-5-5, haiku-5-5, fable-5-2
    // If live returns ONLY sonnet-5-5:
    const liveSonnet: ModelInfo = {
      ref: "anthropic/claude-sonnet-5-5",
      contextWindow: 1000000,
      maxOutput: 128000,
      caps: {
        tools: true,
        parallelTools: true,
        toolChoice: ["auto", "none"],
        forcedToolChoice: false,
        vision: true,
        jsonSchema: true,
        promptCache: "explicit",
        samplingParams: false,
        prefill: false,
        reasoning: null,
      },
      pricing: null,
      freeTier: null,
      availability: "listed",
      evidence: "verified",
      verifiedAt: "2026-11-22",
      source: "live",
    };

    catalog.applyLiveModels("anthropic", [liveSonnet]);

    const sonnet = catalog.getModel("anthropic/claude-sonnet-5-5");
    expect(sonnet?.availability).toBe("listed");

    const opus = catalog.getModel("anthropic/claude-opus-5-5");
    expect(opus?.availability).toBe("not-listed");
  });

  it("MC-3: Offline mode never makes network calls", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-cat-offline-"));
    const cachePath = path.join(tmpDir, "catalog.json");

    const catalog = new ModelCatalog({ cachePath });

    const result = await catalog.refresh("anthropic", {
      offline: true,
      cachePath,
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.refreshed).toEqual([]);

    fetchSpy.mockRestore();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("Effective window calculation (MODEL_CATALOG §8)", () => {
    const catalog = new ModelCatalog();

    // Model with known 1,000,000 window capped at 200,000 default
    const opusWindow = catalog.getEffectiveWindow("anthropic/claude-opus-5-5");
    expect(opusWindow.effectiveWindow).toBe(200000);
    expect(opusWindow.isUnknown).toBe(false);

    // Model with known 1,000,000 window and user raised cap to 500,000
    const raisedWindow = catalog.getEffectiveWindow("anthropic/claude-opus-5-5", 500000);
    expect(raisedWindow.effectiveWindow).toBe(500000);

    // Model with unknown window (unverified zai/glm-5.3-flash) defaults to 32,768
    const unknownWindow = catalog.getEffectiveWindow("zai/glm-5.3-flash");
    expect(unknownWindow.effectiveWindow).toBe(32768);
    expect(unknownWindow.isUnknown).toBe(true);
  });

  it("Role model resolution (ROUTING_AND_BUDGETS §2)", () => {
    const catalog = new ModelCatalog();

    // When main is claude-opus-5-5, summarize finds cheapest same-provider model with context >= 64k & jsonSchema
    const roles = { main: "anthropic/claude-opus-5-5" };
    const summarizeRef = catalog.resolveRoleModel("summarize", roles);
    // claude-haiku-5-5 has inputPerM 0.1 vs opus 4.0 and sonnet 2.0
    expect(summarizeRef).toBe("anthropic/claude-haiku-5-5");

    // Title defaults to summarize
    const titleRef = catalog.resolveRoleModel("title", roles);
    expect(titleRef).toBe("anthropic/claude-haiku-5-5");

    // Review defaults to main if unconfigured
    const reviewRef = catalog.resolveRoleModel("review", roles);
    expect(reviewRef).toBe("anthropic/claude-opus-5-5");
  });
});
