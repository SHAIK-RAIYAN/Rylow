export interface CommandSpec {
  name: string;
  description: string;
  subcommands?: string[] | undefined;
  flags?: string[] | undefined;
}

/**
 * The commands shell completion offers. Each name must be routable
 * (COMMAND_ROUTES in cli.ts, or "run"); a test enforces it, so completion cannot
 * drift from the real command set. Interactive-only slash commands (/agents,
 * /theme, /settings...) are not CLI commands and are not listed here.
 */
export const COMMAND_REGISTRY: Record<string, CommandSpec> = {
  auth: {
    name: "auth",
    description: "Manage credentials and API keys",
    subcommands: ["status", "login", "logout"],
    flags: ["--json", "--with-key-stdin", "--profile", "--no-verify", "--all"],
  },
  doctor: {
    name: "doctor",
    description: "Probe terminal capabilities and system diagnostics",
    flags: ["--json"],
  },
  provider: {
    name: "provider",
    description: "Inspect and manage AI LLM providers and endpoints",
    subcommands: ["list", "show", "test", "add", "remove"],
    flags: [
      "--json",
      "--allow-paid",
      "--yes",
      "--model",
      "--family",
      "--base-url",
      "--api-key-env",
      "--default-model",
      "--num-ctx",
      "--allow-insecure",
    ],
  },
  model: {
    name: "model",
    description: "Inspect, select, and refresh AI model catalog",
    subcommands: ["list", "info", "set", "refresh"],
    flags: ["--json", "--provider", "--all", "--offline"],
  },
  resume: {
    name: "resume",
    description: "Resume previous session",
    flags: ["--json", "--last", "--cwd", "--plain"],
  },
  run: {
    name: "run",
    description: "Run coding agent in headless mode",
    flags: [
      "-p",
      "--json",
      "--stream",
      "--stdin",
      "--yes",
      "--mode",
      "--model",
      "--effort",
      "--background",
      "--allow-background",
      "--cwd",
      "--session",
      "--plain",
    ],
  },
  skills: {
    name: "skills",
    description: "Manage Agent Skills",
    subcommands: ["list", "install", "remove", "update", "trust", "block", "validate"],
    flags: ["--scope", "--trust", "--all", "--check", "--json"],
  },
  mcp: {
    name: "mcp",
    description: "Manage Model Context Protocol servers",
    subcommands: ["list", "add", "remove", "enable", "disable", "test", "import", "presets"],
    flags: ["--preset", "--stdio", "--http", "--from", "--oauth", "--bearer-env"],
  },
  completion: {
    name: "completion",
    description: "Generate shell completion scripts",
    subcommands: ["bash", "zsh", "fish", "powershell"],
  },
  acp: {
    name: "acp",
    description: "Run as an Agent Client Protocol server over stdio",
  },
  update: {
    name: "update",
    description: "Check for a newer Rylow release",
    flags: ["--check", "--force", "--json"],
  },
  uninstall: {
    name: "uninstall",
    description: "Show uninstall steps and optionally remove saved data",
    flags: ["--purge", "--dry-run", "--yes", "--json"],
  },
  bench: {
    name: "bench",
    description: "Run offline performance and capability benchmark suites",
    subcommands: [
      "list",
      "ci",
      "startup",
      "render",
      "memory",
      "tools-schema",
      "edit",
      "recovery",
      "streaming",
      "longctx",
      "multiagent",
      "security",
    ],
    flags: ["--allow-paid", "--ci"],
  },
};
