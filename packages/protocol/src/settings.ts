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

/** A color as #RGB or #RRGGBB. */
export const hexColorSchema = z
  .string()
  .regex(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/, "expected #RGB or #RRGGBB");

/** Quick color overrides (ui.colors); null or absent keeps the theme color. */
export const uiColorsSchema = z
  .object({
    accent: hexColorSchema.nullable().optional(),
    text: hexColorSchema.nullable().optional(),
    subtle: hexColorSchema.nullable().optional(),
    border: hexColorSchema.nullable().optional(),
    background: hexColorSchema.nullable().optional(),
    success: hexColorSchema.nullable().optional(),
    warning: hexColorSchema.nullable().optional(),
    error: hexColorSchema.nullable().optional(),
  })
  .strict();
export type UiColors = z.infer<typeof uiColorsSchema>;

/** One token style in a custom theme file (`~/.rylow/themes/*.json`). */
export const themeTokenStyleSchema = z
  .object({
    fg: z.string().optional(),
    bg: z.string().optional(),
    bold: z.boolean().optional(),
    italic: z.boolean().optional(),
    underline: z.boolean().optional(),
    dim: z.boolean().optional(),
  })
  .strict();

/** Custom theme file. `extends` names a built-in or another custom theme. */
export const userThemeFileSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, "use letters, digits, dot, dash or underscore"),
    extends: z.string().min(1).optional(),
    appearance: z.enum(["dark", "light", "auto"]).optional(),
    palette: z.record(z.string(), hexColorSchema).optional(),
    tokens: z.record(z.string(), themeTokenStyleSchema).optional(),
  })
  .strict();
export type UserThemeFile = z.infer<typeof userThemeFileSchema>;

export const settingsSchema = z.object({
  $schema: z.string().optional(),
  settingsVersion: z.number().int().min(1).default(1),

  // Model roles
  model: z
    .object({
      // Empty until the user picks one: the runtime then resolves a model from the
      // catalog (first provider with credentials, local Ollama) or asks to run /setup.
      main: z.string().default(""),
      plan: z.string().optional(),
      subagent: z.string().optional(),
      review: z.string().optional(),
      summarize: z.string().optional(),
      title: z.string().optional(),
      // Reasoning effort for the main model (written by onboarding and /effort).
      effort: effortLevelSchema.optional(),
      // Models used lately, newest first (the /model picker shows them first).
      recent: z.array(z.string()).max(8).optional(),
    })
    .default({ main: "" }),

  effort: effortLevelSchema.default("high"),

  // First-run wizard outcome: finished, or skipped (so it does not reappear every launch).
  onboarding: z
    .object({
      completed: z.boolean().optional(),
      completedAt: z.string().optional(),
      skipped: z.boolean().optional(),
    })
    .optional(),

  // Permissions & Policy
  permissions: z
    .object({
      mode: approvalModeSchema.default("auto-edit"),
      allowYolo: z.boolean().default(false),
      additionalDirectories: z.array(z.string()).default([]),
      rules: z.array(ruleSchema).default([]),
      // Globs of secret files (.env, keys) read_file may return. User/managed scope only.
      allowSecretRead: z.array(z.string()).default([]),
    })
    .default({
      mode: "auto-edit",
      allowYolo: false,
      additionalDirectories: [],
      rules: [],
      allowSecretRead: [],
    }),

  // Sandbox
  sandbox: z
    .object({
      mode: z.enum(["auto", "off", "srt", "docker"]).default("auto"),
      // Run shell and run_check inside the OS sandbox: "auto" = macOS (sandbox-exec) and
      // Linux (bwrap) when available, never on Windows; "on" = required (commands are refused
      // if the sandbox cannot start); "off" = never.
      enabled: z.enum(["auto", "on", "off"]).default("auto"),
      network: z.enum(["off", "allowlist", "on"]).default("allowlist"),
      // Extra hosts sandboxed commands may reach when network is "allowlist" (added to the
      // package registries). A host also matches its subdomains.
      allowedHosts: z.array(z.string()).default([]),
      // Where commands run. "auto" = the OS sandbox of this platform (macOS, Linux; none on
      // Windows). "wsl" and "docker" are opt-in providers, mainly for Windows. "none" = no
      // sandbox provider.
      provider: z.enum(["auto", "none", "wsl", "docker"]).default("auto"),
      // Container image for sandbox.provider = "docker" (needs git, node and your toolchain).
      image: z.string().default("node:22-bookworm"),
    })
    .default({
      mode: "auto",
      enabled: "auto",
      network: "allowlist",
      allowedHosts: [],
      provider: "auto",
      image: "node:22-bookworm",
    }),

  // Audit log of decisions (approvals, denials, refused env, blocked egress) in ~/.rylow/audit
  audit: z
    .object({
      enabled: z.boolean().default(true),
    })
    .default({ enabled: true }),

  // Opt-in tool hooks: shell commands run around tool calls. User settings only.
  hooks: z
    .object({
      preToolUse: z.array(z.string()).default([]),
      postToolUse: z.array(z.string()).default([]),
      timeoutMs: z.number().int().positive().default(10000),
    })
    .default({ preToolUse: [], postToolUse: [], timeoutMs: 10000 }),

  // Shell
  shell: z
    .object({
      windowsShell: z.enum(["pwsh", "powershell", "cmd", "gitbash"]).default("pwsh"),
      maxOutputBytes: z.number().int().positive().default(30000),
      envAllowlist: z.array(z.string()).default([]),
      // Command names (basenames, e.g. "make") the shell risk classifier treats as read-only.
      safeCommands: z.array(z.string()).default([]),
      // Command names (basenames, e.g. "terraform") the classifier always ranks as dangerous.
      dangerousCommands: z.array(z.string()).default([]),
    })
    .default({
      windowsShell: "pwsh",
      maxOutputBytes: 30000,
      envAllowlist: [],
      safeCommands: [],
      dangerousCommands: [],
    }),

  // Tools
  tools: z
    .object({
      maxOutputTokens: z.number().int().positive().default(8000),
      maxOutputBytes: z.number().int().positive().default(30000),
      // Calls in flight at once when the model asks for several read-only tools.
      maxConcurrency: z.number().int().min(1).max(16).default(8),
    })
    .default({ maxOutputTokens: 8000, maxOutputBytes: 30000, maxConcurrency: 8 }),

  // Context & Compaction
  context: z
    .object({
      maxTokens: z.number().int().positive().nullable().default(200000),
      compactAt: z.number().min(0.1).max(0.95).default(0.8),
      // Put a ranked symbol map of the repository (about 1.5k tokens) in the system prompt.
      repoMapInPrompt: z.boolean().default(true),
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
      repoMapInPrompt: true,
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

  // Verify-after-edit: checks the loop runs once a run has changed files
  checks: z
    .object({
      verifyAfterEdit: z.boolean().default(true),
      verifyKinds: z
        .array(z.enum(["test", "lint", "typecheck", "build", "format"]))
        .default(["typecheck", "test"]),
      maxFixAttempts: z.number().int().min(0).max(10).default(3),
    })
    .default({ verifyAfterEdit: true, verifyKinds: ["typecheck", "test"], maxFixAttempts: 3 }),

  // Agent loop
  loop: z
    .object({
      // Answer a bare "hi" or "thanks" locally, without calling the model.
      greetingFastPath: z.boolean().default(true),
      // Small models get fewer tools, a short prompt and one tool call per turn. auto picks by model size.
      profile: z.enum(["auto", "small", "full"]).default("auto"),
    })
    .default({ greetingFastPath: true, profile: "auto" }),

  // Memory
  memory: z
    .object({
      autoAccept: z.boolean().default(false),
    })
    .default({ autoAccept: false }),

  // Session storage: old sessions are pruned at startup
  sessions: z
    .object({
      retentionDays: z.number().int().positive().default(30),
      maxTotalMb: z.number().int().positive().default(2048),
    })
    .default({ retentionDays: 30, maxTotalMb: 2048 }),

  // Agents & Orchestration
  agents: z
    .object({
      enabled: z.boolean().default(true),
      maxConcurrent: z.number().int().min(1).max(6).default(3),
      maxDepth: z.number().int().min(1).max(2).default(1),
      maxPerTask: z.number().int().min(1).max(12).default(6),
      maxPerSession: z.number().int().min(1).max(200).default(30),
      keepWorktrees: z.boolean().default(false),
      /** When a writer's changes cannot be merged even after a rebase, run it once more on the current code. */
      rerunOnConflict: z.boolean().default(true),
      background: z.boolean().default(false),
      backgroundTimeoutSec: z.number().int().positive().default(7200),
    })
    .default({
      enabled: true,
      maxConcurrent: 3,
      maxDepth: 1,
      maxPerTask: 6,
      maxPerSession: 30,
      keepWorktrees: false,
      rerunOnConflict: true,
      background: false,
      backgroundTimeoutSec: 7200,
    }),

  // Budgets
  budget: z
    .object({
      maxCostUsd: z.number().positive().nullable().default(null),
      maxTurns: z.number().int().positive().default(200),
      // Stop a run after this many minutes or tokens (null = no limit); Rylow writes a short summary first.
      maxMinutes: z.number().positive().nullable().default(null),
      maxTokens: z.number().int().positive().nullable().default(null),
      subagentShare: z.number().min(0.1).max(0.9).default(0.5),
      hostedApisEnabled: z.boolean().default(true),
    })
    .default({
      maxCostUsd: null,
      maxTurns: 200,
      maxMinutes: null,
      maxTokens: null,
      subagentShare: 0.5,
      hostedApisEnabled: true,
    }),

  // Routing
  routing: z
    .object({
      // Legacy: nothing reads it (the automatic router was removed, DEC-0123).
      mode: z.enum(["off", "suggest", "auto"]).default("suggest"),
      // Models to try, in order, when the main model keeps failing (rate limit, overload,
      // quota, model removed, refusal) or its context window is too small. Full refs such
      // as "openrouter/meta-llama/llama-4-maverick:free". Empty: never switch models.
      fallback: z.array(z.string()).default([]),
    })
    .default({ mode: "suggest", fallback: [] }),

  // Terminal UI
  ui: z
    .object({
      theme: z.string().default("auto"),
      maxFps: z.number().int().min(10).max(60).default(30),
      // Fill the whole fullscreen screen with the theme background. auto: when a theme is chosen by
      // name (not "auto"); on: always; off: never. Older files wrote true/false.
      paintBackground: z
        .preprocess(
          (v) => (v === true ? "on" : v === false ? "off" : v),
          z.enum(["auto", "on", "off"]),
        )
        .default("auto"),
      // The big RYLOW wordmark above the welcome box, or one compact line.
      banner: z.enum(["big", "compact"]).default("big"),
      terminalBackground: z.enum(["off", "set", "force"]).default("off"),
      hyperlinks: z.enum(["auto", "on", "off"]).default("auto"),
      screenReader: z.enum(["auto", "on", "off"]).default("auto"),
      reducedMotion: z.boolean().default(false),
      // How much the UI moves: full, reduced (still glyphs, no fades or pacing), off (nothing animates).
      // RYLOW_MOTION=off|reduced, NO_MOTION=1, a screen reader and SSH lower it (RYLOW_MOTION=full opts back in over SSH).
      motion: z.enum(["full", "reduced", "off"]).default("full"),
      // Quick color overrides applied on top of the active theme.
      colors: uiColorsSchema.default({}),
      // Draw boxes, glyphs and spinners with plain ASCII characters.
      ascii: z.boolean().default(false),
      // Capture the mouse wheel for chat scrolling; false leaves text selection to the terminal.
      mouse: z.boolean().default(true),
      // fullscreen uses the alternate screen; inline draws in the normal scrollback (--no-alt-screen).
      screen: z.enum(["fullscreen", "inline"]).default("fullscreen"),
      // Model reasoning: one collapsed line, the full text, or nothing.
      showReasoning: z.enum(["collapsed", "full", "hidden"]).default("collapsed"),
    })
    .default({
      theme: "auto",
      maxFps: 30,
      paintBackground: "auto",
      banner: "big",
      terminalBackground: "off",
      hyperlinks: "auto",
      screenReader: "auto",
      reducedMotion: false,
      motion: "full",
      colors: {},
      ascii: false,
      mouse: true,
      screen: "fullscreen",
      showReasoning: "collapsed",
    }),

  // Voice input (speech to text in the composer; English only, nothing is ever sent for you)
  voice: z
    .object({
      // Off until /voice setup has installed the runtime and the models.
      enabled: z.boolean().default(false),
      // Hold Space for one second to talk. Ctrl+Space and /voice always work when voice is on.
      holdToTalk: z.boolean().default(true),
      // local runs on this machine and is free; deepgram sends audio to Deepgram with your own key.
      engine: z.enum(["local", "deepgram"]).default("local"),
      profile: z.enum(["light", "standard", "quality"]).default("standard"),
      // Cloud only; the local engine is English.
      language: z.enum(["en", "en-IN", "en-GB", "en-US"]).default("en"),
      // Input device id from the voice device list; empty uses the system default.
      device: z.string().max(200).default(""),
      // Fix spoken code ("src slash config dot ts") and developer words after the engine.
      correction: z.boolean().default(true),
      // Extra words to listen for: names, products, project terms.
      customTerms: z.array(z.string().trim().min(1).max(60)).max(200).default([]),
    })
    .default({
      enabled: false,
      holdToTalk: true,
      engine: "local",
      profile: "standard",
      language: "en",
      device: "",
      correction: true,
      customTerms: [],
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
      searchProvider: z
        .enum(["auto", "brave", "tavily", "exa", "searxng", "duckduckgo"])
        .default("auto"),
      searxngUrl: z.string().nullable().default(null),
      /** Allow the keyless DuckDuckGo fallback when no search backend is configured. */
      allowKeylessSearch: z.boolean().default(true),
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
      allowKeylessSearch: true,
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

  // Provider overrides and custom providers (`rylow provider add`). For a
  // built-in id these override baseUrl / defaultModel / headers; any other id
  // registers a custom provider. baseUrl, apiKeyEnv, headers and
  // allowInsecure are honoured from user/managed settings only.
  providers: z
    .record(
      z.string().regex(/^[a-z0-9][a-z0-9_-]*$/),
      z.object({
        name: z.string().optional(),
        family: z
          .enum(["openai-chat", "openai-responses", "anthropic-messages", "google-genai"])
          .optional(),
        baseUrl: z.string().url().optional(),
        apiKeyEnv: z.string().optional(),
        authType: z.enum(["none", "bearer", "header"]).optional(),
        authHeader: z.string().optional(),
        defaultModel: z.string().optional(),
        headers: z.record(z.string(), z.string()).optional(),
        // Ollama: context length sent as options.num_ctx (default 32768).
        numCtx: z.number().int().positive().optional(),
        // Allow plain http:// to a public host (refused by default).
        allowInsecure: z.boolean().optional(),
      }),
    )
    .default({}),

  // Provider HTTP timeouts. Unset, each provider gets its own default (hosted APIs 120s, local
  // engines minutes, see @rylow/ai http-guard); a value here applies to every provider.
  network: z
    .object({
      // Max wait for response headers after sending a model request.
      connectTimeoutMs: z.number().int().positive().optional(),
      // Max wait for the first response body chunk after headers.
      firstChunkTimeoutMs: z.number().int().positive().optional(),
      // Max silence between streamed chunks before the request is aborted.
      idleTimeoutMs: z.number().int().positive().optional(),
      // Optional overall request deadline covering headers + full stream.
      requestTimeoutMs: z.number().int().positive().optional(),
    })
    .default({}),

  // Prompt caching
  cache: z
    .object({
      // How long Anthropic keeps a cached prompt prefix. "1h" costs 2x input to write (instead of
      // 1.25x) and pays off in sessions with pauses longer than 5 minutes.
      anthropicTtl: z.enum(["5m", "1h"]).default("5m"),
    })
    .default({ anthropicTtl: "5m" }),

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
