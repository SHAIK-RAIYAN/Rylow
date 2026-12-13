import { describe, expect, it } from "vitest";
import {
  CURRENT_SETTINGS_VERSION,
  DEFAULT_SETTINGS,
  getSettingsJsonSchema,
  migrateAndValidateSettings,
  ruleSchema,
  settingsSchema,
} from "../src/settings.js";

describe("Settings module", () => {
  it("validates default settings against schema", () => {
    expect(DEFAULT_SETTINGS.settingsVersion).toBe(CURRENT_SETTINGS_VERSION);
    // KI-020: no hard-coded default model; the runtime resolves one or asks for /setup.
    expect(DEFAULT_SETTINGS.model.main).toBe("");
    expect(DEFAULT_SETTINGS.permissions.mode).toBe("auto-edit");
    expect(DEFAULT_SETTINGS.permissions.allowYolo).toBe(false);
    expect(DEFAULT_SETTINGS.context.maxTokens).toBe(200000);
    expect(DEFAULT_SETTINGS.context.compactAt).toBe(0.8);
    expect(DEFAULT_SETTINGS.agents.maxConcurrent).toBe(3);
    expect(DEFAULT_SETTINGS.agents.background).toBe(false);
    expect(DEFAULT_SETTINGS.agents.backgroundTimeoutSec).toBe(7200);
    expect(DEFAULT_SETTINGS.web.enabled).toBe(true);
    expect(DEFAULT_SETTINGS.web.searchProvider).toBe("auto");
    expect(DEFAULT_SETTINGS.web.maxFetchBytes).toBe(200000);
    expect(DEFAULT_SETTINGS.telemetry.enabled).toBe(false);

    expect(settingsSchema.parse(DEFAULT_SETTINGS)).toEqual(DEFAULT_SETTINGS);
  });

  it("validates custom permission rules", () => {
    const allowRule = {
      effect: "allow" as const,
      tool: "shell",
      pattern: "npm test",
      scope: "project" as const,
    };
    expect(ruleSchema.parse(allowRule)).toEqual(allowRule);

    const denyRule = {
      effect: "deny" as const,
      tool: "read_file",
      path: "**/secrets/**",
    };
    expect(ruleSchema.parse(denyRule)).toEqual(denyRule);

    expect(() => ruleSchema.parse({ effect: "invalid", tool: "shell" })).toThrow();
  });

  it("runs v0 to v1 migration successfully", () => {
    const v0Config = {
      model: {
        roles: {
          main: "anthropic/claude-3-5-sonnet",
          review: "openai/gpt-4o",
        },
      },
      permissions: {
        mode: "ask",
      },
    };

    const migrated = migrateAndValidateSettings(v0Config);
    expect(migrated.settingsVersion).toBe(1);
    expect(migrated.model.main).toBe("anthropic/claude-3-5-sonnet");
    expect(migrated.model.review).toBe("openai/gpt-4o");
    expect(migrated.permissions.mode).toBe("ask");
    expect(migrated.context.maxTokens).toBe(200000);
  });

  it("handles null or empty inputs in migrateAndValidateSettings", () => {
    const fromNull = migrateAndValidateSettings(null);
    expect(fromNull.settingsVersion).toBe(1);
    expect(fromNull.model.main).toBe("");

    const fromEmpty = migrateAndValidateSettings({});
    expect(fromEmpty.settingsVersion).toBe(1);
  });

  it("generates and exports JSON schema", () => {
    const schema = getSettingsJsonSchema();
    expect(schema).toBeDefined();
    expect(typeof schema).toBe("object");
  });
});
