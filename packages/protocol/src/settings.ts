import { z } from "zod";
import { approvalModeSchema } from "./tools.js";

export const ruleSchema = z.object({
  effect: z.enum(["allow", "ask", "deny"]),
  tool: z.string().min(1),
  pattern: z.string().optional(),
  path: z.string().optional(),
  domain: z.string().optional(),
  scope: z.enum(["user", "project", "local", "session", "managed"]).optional(),
});
export type PermissionRule = z.infer<typeof ruleSchema>;

export const effortLevelSchema = z.enum(["minimal", "low", "medium", "high", "xhigh", "max"]);
export type EffortLevel = z.infer<typeof effortLevelSchema>;

export const settingsSchema = z.object({
  $schema: z.string().optional(),
  settingsVersion: z.number().int().min(1).default(1),

  // Model roles
  model: z
    .object({
      main: z.string().default("openai/gpt-4o"),
      effort: effortLevelSchema.optional(),
      plan: z.string().optional(),
      subagent: z.string().optional(),
      review: z.string().optional(),
      summarize: z.string().optional(),
      title: z.string().optional(),
    })
    .default({ main: "openai/gpt-4o" }),

  effort: effortLevelSchema.default("high"),

  // Permissions & Policy
  permissions: z
    .object({
      mode: approvalModeSchema.default("auto-edit"),
      allowYolo: z.boolean().default(false),
      additionalDirectories: z.array(z.string()).default([]),
      protectInstructions: z.boolean().default(true),
      rules: z.array(ruleSchema).default([]),
    })
    .default({
      mode: "auto-edit",
      allowYolo: false,
      additionalDirectories: [],
      protectInstructions: true,
      rules: [],
    }),

  // Sandbox
  sandbox: z
    .object({
      mode: z.enum(["auto", "off", "srt", "docker"]).default("auto"),
      network: z.enum(["off", "allowlist", "on"]).default("allowlist"),
    })
    .default({ mode: "auto", network: "allowlist" }),

  // Shell
  shell: z
    .object({
      windowsShell: z.enum(["pwsh", "powershell", "cmd", "gitbash"]).default("pwsh"),
      maxOutputBytes: z.number().int().positive().default(30000),
      envAllowlist: z.array(z.string()).default([]),
    })
    .default({ windowsShell: "pwsh", maxOutputBytes: 30000, envAllowlist: [] }),

  // Tools
  tools: z
    .object({
      maxOutputTokens: z.number().int().positive().default(8000),
      maxOutputBytes: z.number().int().positive().default(30000),
    })
    .default({ maxOutputTokens: 8000, maxOutputBytes: 30000 }),

  // Context & Compaction
  context: z
    .object({
      maxTokens: z.number().int().positive().nullable().default(200000),
      compactAt: z.number().min(0.1).max(0.95).default(0.8),
      semanticIndex: z
        .object({
          enabled: z.boolean().default(false),
          provider: z.string().nullable().default(null),
          model: z.string().default("nomic-embed-text"),
        })
        .default({ enabled: false, provider: null, model: "nomic-embed-text" }),
    })
    .default({
      maxTokens: 200000,
      compactAt: 0.8,
      semanticIndex: { enabled: false, provider: null, model: "nomic-embed-text" },
    }),

  // Checkpoints
  checkpoints: z
    .object({
      maxSizeMB: z.number().int().positive().default(500),
      maxFileMB: z.number().int().positive().default(50),
      retentionDays: z.number().int().positive().default(14),
    })
    .default({ maxSizeMB: 500, maxFileMB: 50, retentionDays: 14 }),

  // Memory
  memory: z
    .object({
      autoAccept: z.boolean().default(false),
    })
    .default({ autoAccept: false }),

  // Agent Turn & Cost Budgets
  agent: z
    .object({
      maxTurns: z.number().int().positive().default(200),
      maxCostUsd: z.number().positive().nullable().default(null),
    })
    .default({ maxTurns: 200, maxCostUsd: null }),

  // Agents & Orchestration
  agents: z
    .object({
      enabled: z.boolean().default(true),
      maxConcurrent: z.number().int().min(1).max(6).default(3),
      maxDepth: z.number().int().min(1).max(2).default(1),
      maxPerTask: z.number().int().min(1).max(12).default(6),
      asyncDelegate: z.boolean().default(true),
      keepWorktrees: z.boolean().default(false),
      background: z.boolean().default(false),
      backgroundTimeoutSec: z.number().int().positive().default(7200),
    })
    .default({
      enabled: true,
      maxConcurrent: 3,
      maxDepth: 1,
      maxPerTask: 6,
      asyncDelegate: true,
      keepWorktrees: false,
      background: false,
      backgroundTimeoutSec: 7200,
    }),

  // Budgets
  budget: z
    .object({
      maxCostUsd: z.number().positive().nullable().default(null),
      maxTurns: z.number().int().positive().default(200),
      subagentShare: z.number().min(0.1).max(0.9).default(0.5),
      hostedApisEnabled: z.boolean().default(true),
    })
    .default({
      maxCostUsd: null,
      maxTurns: 200,
      subagentShare: 0.5,
      hostedApisEnabled: true,
    }),

  // Routing
  routing: z
    .object({
      mode: z.enum(["off", "suggest", "auto"]).default("suggest"),
    })
    .default({ mode: "suggest" }),

  // Terminal UI
  ui: z
    .object({
      theme: z.string().default("dark"),
      maxFps: z.number().int().min(10).max(60).default(30),
      paintBackground: z.boolean().default(false),
      terminalBackground: z.enum(["off", "set", "force"]).default("off"),
      hyperlinks: z.enum(["auto", "on", "off"]).default("auto"),
      screenReader: z.enum(["auto", "on", "off"]).default("auto"),
      reducedMotion: z.boolean().default(false),
    })
    .default({
      theme: "dark",
      maxFps: 30,
      paintBackground: false,
      terminalBackground: "off",
      hyperlinks: "auto",
      screenReader: "auto",
      reducedMotion: false,
    }),

  // Privacy & Telemetry
  privacy: z
    .object({
      acknowledged: z.record(z.string(), z.unknown()).default({}),
    })
    .default({ acknowledged: {} }),

  // MCP (Model Context Protocol) Settings
  mcp: z
    .object({
      enabled: z.boolean().default(true),
      servers: z.record(z.string(), z.record(z.string(), z.unknown())).default({}),
      defaultTimeoutMs: z.number().int().positive().default(60000),
      startupTimeoutMs: z.number().int().positive().default(20000),
      maxOutputBytes: z.number().int().positive().default(100000),
      lazyThreshold: z.number().int().positive().default(20),
      approvedProjectServers: z.record(z.string(), z.boolean()).default({}),
    })
    .default({
      enabled: true,
      servers: {},
      defaultTimeoutMs: 60000,
      startupTimeoutMs: 20000,
      maxOutputBytes: 100000,
      lazyThreshold: 20,
      approvedProjectServers: {},
    }),

  // Web & Search Settings
  web: z
    .object({
      enabled: z.boolean().default(true),
      searchProvider: z.enum(["auto", "brave", "tavily", "exa", "searxng"]).default("auto"),
      searxngUrl: z.string().nullable().default(null),
      maxFetchBytes: z.number().int().positive().default(200000),
      allowedDomains: z.array(z.string()).default([]),
      deniedDomains: z.array(z.string()).default([]),
      allowPrivateNetwork: z.boolean().default(false),
      allowGitHubRead: z.boolean().default(true),
      fetchTimeoutMs: z.number().int().positive().default(20000),
    })
    .default({
      enabled: true,
      searchProvider: "auto",
      searxngUrl: null,
      maxFetchBytes: 200000,
      allowedDomains: [],
      deniedDomains: [],
      allowPrivateNetwork: false,
      allowGitHubRead: true,
      fetchTimeoutMs: 20000,
    }),

  // LSP Settings
  lsp: z
    .object({
      enabled: z.boolean().default(true),
      servers: z
        .record(
          z.string(),
          z.object({
            command: z.array(z.string()),
            extensions: z.array(z.string()),
            rootMarkers: z.array(z.string()),
          }),
        )
        .default({
          typescript: {
            command: ["typescript-language-server", "--stdio"],
            extensions: [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"],
            rootMarkers: ["tsconfig.json", "package.json"],
          },
          python: {
            command: ["pyright-langserver", "--stdio"],
            extensions: [".py"],
            rootMarkers: ["pyproject.toml", "setup.py"],
          },
          go: {
            command: ["gopls"],
            extensions: [".go"],
            rootMarkers: ["go.mod"],
          },
          rust: {
            command: ["rust-analyzer"],
            extensions: [".rs"],
            rootMarkers: ["Cargo.toml"],
          },
        }),
      diagnosticsAfterEdit: z.boolean().default(true),
      diagnosticsWaitMs: z.number().int().positive().default(1500),
      maxDiagnosticsPerFile: z.number().int().positive().default(20),
      idleShutdownMs: z.number().int().positive().default(600000),
    })
    .default({
      enabled: true,
      servers: {
        typescript: {
          command: ["typescript-language-server", "--stdio"],
          extensions: [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"],
          rootMarkers: ["tsconfig.json", "package.json"],
        },
        python: {
          command: ["pyright-langserver", "--stdio"],
          extensions: [".py"],
          rootMarkers: ["pyproject.toml", "setup.py"],
        },
        go: {
          command: ["gopls"],
          extensions: [".go"],
          rootMarkers: ["go.mod"],
        },
        rust: {
          command: ["rust-analyzer"],
          extensions: [".rs"],
          rootMarkers: ["Cargo.toml"],
        },
      },
      diagnosticsAfterEdit: true,
      diagnosticsWaitMs: 1500,
      maxDiagnosticsPerFile: 20,
      idleShutdownMs: 600000,
    }),

  // Network & Provider Timeouts
  network: z
    .object({
      connectTimeoutMs: z.number().int().positive().default(30000),
      idleTimeoutMs: z.number().int().positive().default(120000),
    })
    .default({ connectTimeoutMs: 30000, idleTimeoutMs: 120000 }),

  update: z
    .object({
      checkOnStartup: z.boolean().default(true),
    })
    .default({ checkOnStartup: true }),

  telemetry: z
    .object({
      enabled: z.literal(false).default(false),
    })
    .default({ enabled: false }),
});

export type Settings = z.infer<typeof settingsSchema>;

export const DEFAULT_SETTINGS: Settings = settingsSchema.parse({});

// Migration framework
export type MigrationFn = (raw: Record<string, unknown>) => Record<string, unknown>;

export const MIGRATIONS: Record<number, MigrationFn> = {
  1: (raw) => {
    // Migration from v0 to v1
    const result = { ...raw };
    if (
      !result.settingsVersion ||
      typeof result.settingsVersion !== "number" ||
      result.settingsVersion < 1
    ) {
      result.settingsVersion = 1;
    }
    // Handle any legacy model.roles nesting if present
    if (
      result.model &&
      typeof result.model === "object" &&
      "roles" in (result.model as Record<string, unknown>)
    ) {
      const legacyRoles = (result.model as Record<string, unknown>).roles as Record<
        string,
        unknown
      >;
      delete (result.model as Record<string, unknown>).roles;
      Object.assign(result.model, legacyRoles);
    }
    return result;
  },
};

export const CURRENT_SETTINGS_VERSION = 1;

/**
 * Migrates a raw settings object up to the current settingsVersion and validates against schema
 */
export function migrateAndValidateSettings(rawInput: unknown): Settings {
  if (!rawInput || typeof rawInput !== "object") {
    return settingsSchema.parse({});
  }

  let current = { ...(rawInput as Record<string, unknown>) };
  let version = typeof current.settingsVersion === "number" ? current.settingsVersion : 0;

  while (version < CURRENT_SETTINGS_VERSION) {
    const nextVersion = version + 1;
    const migration = MIGRATIONS[nextVersion];
    if (migration) {
      current = migration(current);
      version = nextVersion;
    } else {
      break;
    }
  }

  current.settingsVersion = CURRENT_SETTINGS_VERSION;
  return settingsSchema.parse(current);
}

export function getSettingsJsonSchema(): Record<string, unknown> {
  if (
    typeof (z as unknown as { toJSONSchema?: (s: unknown) => Record<string, unknown> })
      .toJSONSchema === "function"
  ) {
    return (z as unknown as { toJSONSchema: (s: unknown) => Record<string, unknown> }).toJSONSchema(
      settingsSchema,
    );
  }
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: "RylowSettings",
    type: "object",
  };
}
