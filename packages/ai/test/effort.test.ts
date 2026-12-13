import { describe, expect, it } from "vitest";
import { SEED_CATALOG } from "../src/catalog/index.js";
import { getModelEffortInfo, validateEffortLevel } from "../src/effort.js";

describe("Effort Mapping & Level Hiding (M3-T13 / MC-4)", () => {
  it("MC-4: Anthropic models hide 'minimal' and support low, medium, high, max, and native extra 'xhigh'", () => {
    const opus = SEED_CATALOG.models.find((m) => m.ref === "anthropic/claude-opus-5-5");
    expect(opus).toBeDefined();

    const info = getModelEffortInfo(opus);
    expect(info.supported).toBe(true);
    expect(info.param).toBe("output_config.effort");
    // 'minimal' must be hidden because native equivalent is null
    expect(info.supportedLevels).not.toContain("minimal");
    expect(info.supportedLevels).toEqual(["low", "medium", "high", "max"]);
    // 'xhigh' is in native extras
    expect(info.nativeExtras).toContain("xhigh");

    // Validate levels
    expect(validateEffortLevel(opus, "minimal").valid).toBe(false);
    expect(validateEffortLevel(opus, "high").valid).toBe(true);
    expect(validateEffortLevel(opus, "xhigh").valid).toBe(true);
    expect(validateEffortLevel(opus, "xhigh").isOverride).toBe(true);
  });

  it("MC-4: DeepSeek models map minimal->low, low->low, medium->high, high->high, max->max", () => {
    const deepseek = SEED_CATALOG.models.find((m) => m.ref === "deepseek/deepseek-v4-pro");
    expect(deepseek).toBeDefined();

    const info = getModelEffortInfo(deepseek);
    expect(info.supported).toBe(true);
    expect(info.param).toBe("reasoning_effort");
    expect(info.supportedLevels).toEqual(["minimal", "low", "medium", "high", "max"]);
    expect(info.mappings.minimal).toBe("low");
    expect(info.mappings.low).toBe("low");
    expect(info.mappings.medium).toBe("high");
    expect(info.mappings.high).toBe("high");
    expect(info.mappings.max).toBe("max");
  });

  it("MC-4: xAI Grok models hide 'minimal' and map max->xhigh", () => {
    const grok = SEED_CATALOG.models.find((m) => m.ref === "xai/grok-4.7");
    expect(grok).toBeDefined();

    const info = getModelEffortInfo(grok);
    expect(info.supported).toBe(true);
    expect(info.supportedLevels).not.toContain("minimal");
    expect(info.supportedLevels).toEqual(["low", "medium", "high", "max"]);
    expect(info.mappings.max).toBe("xhigh");
  });

  it("Returns not supported for models without reasoning capabilities", () => {
    // gpt-6.2-sol: its docs list no effort values, so the catalog maps none.
    const flash = SEED_CATALOG.models.find((m) => m.ref === "openai/gpt-6.2-sol");
    expect(flash).toBeDefined();

    const info = getModelEffortInfo(flash);
    expect(info.supported).toBe(false);
    expect(info.supportedLevels).toEqual([]);

    const val = validateEffortLevel(flash, "high");
    expect(val.valid).toBe(false);
    expect(val.error).toContain("Reasoning effort is not supported");
  });
});
