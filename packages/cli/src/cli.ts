import { RYLOW_VERSION } from "@rylow/protocol";
import { parseArgs } from "./args.js";
import { runAuthCommand } from "./commands/auth.js";
import { type DoctorIO, runDoctor } from "./commands/doctor.js";
import { runProviderCommand } from "./commands/provider.js";

export const CLI_NAME = "rylow";
export const CLI_VERSION = RYLOW_VERSION;
export { RYLOW_VERSION };

export interface CliIO extends DoctorIO {
  stdin?: NodeJS.ReadableStream | undefined;
  cwd?: (() => string) | undefined;
}

export function formatHelp(): string {
  return `Rylow — Fast, Beautiful, Resilient Terminal AI Coding Agent

Usage:
  rylow [command] [flags]

Commands:
  acp                             Run Agent Client Protocol server over stdio
  auth [status|login|logout]      Manage API keys, credentials, and OS keychain storage
  bench                           Run offline benchmark suites
  completion [shell]              Generate shell completion scripts (bash, zsh, fish, pwsh)
  doctor                          Probe and report terminal capabilities and system diagnostics
  help                            Show command help
  mcp                             Inspect and manage configured MCP servers
  model [list|info|set|refresh]   Inspect, select, and refresh AI model catalog
  provider [list]                 Inspect and list configured AI LLM providers and endpoints
  resume [session-id]             Resume previous session and recover from interrupted tool calls
  run [prompt]                    Run coding agent in headless, background, or interactive mode
  skills                          List, inspect, trust, or block workspace/user skills
  uninstall                       Cleanly remove Rylow configuration, sessions, and binary hints
  update                          Check for and install CLI updates
  version                         Show Rylow version

Flags:
  -v, --version                   Show Rylow version
  -h, --help                      Show command help
  -p <prompt>                     Run single-turn headless prompt
  --background                    Detach headless run as a background session
  --json                          Output responses or diagnostics in JSON format
  --plain                         Disable colors, animations, and alternate screen
`;
}

const KNOWN_COMMANDS = new Set([
  "auth",
  "doctor",
  "provider",
  "run",
  "resume",
  "model",
  "skills",
  "mcp",
  "completion",
  "__complete",
  "uninstall",
  "update",
  "acp",
  "bench",
  "version",
  "help",
]);

/**
 * Main CLI execution router
 */
export async function runCli(
  rawArgs: string[] = process.argv.slice(2),
  io: CliIO = {},
): Promise<number> {
  if (process.env.NODE_ENV !== "test" && !process.env.VITEST) {
    try {
      if (typeof process.loadEnvFile === "function") {
        process.loadEnvFile();
      }
    } catch {
      // Ignore missing or unreadable .env file
    }
  }

  const stdout = io.stdout ?? process.stdout;
  const env = io.env ?? process.env;
  const isTTY = Boolean(
    env.RYLOW_TEST_TTY === "1" || (stdout as unknown as { isTTY?: boolean }).isTTY,
  );
  const parsed = parseArgs(rawArgs);

  if (parsed.flags.version || parsed.command === "version") {
    stdout.write(`rylow ${RYLOW_VERSION}\n`);
    return 0;
  }

  if (parsed.flags.help || parsed.command === "help") {
    stdout.write(formatHelp());
    return 0;
  }

  // Headless runner: rylow run "prompt" or rylow -p "prompt"
  if (parsed.command === "run" || parsed.flags.p !== undefined) {
    if (parsed.flags.background) {
      const { runBackgroundSession } = await import("./commands/background.js");
      return runBackgroundSession(parsed, io);
    }
    const prompt =
      typeof parsed.flags.p === "string"
        ? parsed.flags.p
        : [parsed.command === "run" ? "" : parsed.command, ...parsed.positionals]
            .filter(Boolean)
            .join(" ");
    const { runHeadless } = await import("./headless/runner.js");
    const res = await runHeadless({
      prompt,
      json: parsed.flags.json,
      yes: Boolean(parsed.flags.yes),
      mode:
        typeof parsed.flags.mode === "string"
          ? (parsed.flags.mode as import("@rylow/protocol").ApprovalMode)
          : undefined,
      model: typeof parsed.flags.model === "string" ? parsed.flags.model : undefined,
      effort: typeof parsed.flags.effort === "string" ? parsed.flags.effort : undefined,
      apiKey: typeof parsed.flags["api-key"] === "string" ? parsed.flags["api-key"] : undefined,
      io,
    });
    return res.exitCode;
  }

  // Interactive TUI when no subcommand is provided (e.g. rylow, rylow --theme tokyo-night, rylow --model ...)
  if (!parsed.command) {
    if (isTTY) {
      const { runInteractiveApp } = await import("./interactive/app.js");
      return runInteractiveApp({
        io: io as unknown as import("./interactive/types.js").InteractiveAppOptions["io"],
        plain: parsed.flags.plain,
        theme: typeof parsed.flags.theme === "string" ? parsed.flags.theme : undefined,
        model: typeof parsed.flags.model === "string" ? parsed.flags.model : undefined,
        effort: typeof parsed.flags.effort === "string" ? parsed.flags.effort : undefined,
        apiKey: typeof parsed.flags["api-key"] === "string" ? parsed.flags["api-key"] : undefined,
        mode:
          typeof parsed.flags.mode === "string"
            ? (parsed.flags.mode as import("@rylow/protocol").ApprovalMode)
            : undefined,
      });
    }
    stdout.write(formatHelp());
    return 0;
  }

  if (parsed.command === "doctor") {
    return runDoctor(parsed, io);
  }

  if (parsed.command === "auth") {
    return runAuthCommand(parsed, io);
  }

  if (parsed.command === "provider") {
    return runProviderCommand(parsed, io);
  }

  if (parsed.command === "model") {
    const { runModelCommand } = await import("./commands/model.js");
    return runModelCommand(parsed, io);
  }

  if (parsed.command === "resume") {
    const { runResumeCommand } = await import("./commands/resume.js");
    return runResumeCommand(parsed, io);
  }

  if (parsed.command === "completion") {
    const { runCompletionCommand } = await import("./commands/completion.js");
    return runCompletionCommand(parsed, io);
  }

  if (parsed.command === "__complete") {
    const { runCompleteHiddenCommand } = await import("./commands/completion.js");
    return runCompleteHiddenCommand(parsed, io);
  }

  if (parsed.command === "skills") {
    const { runSkillsCommand } = await import("./commands/skills.js");
    return runSkillsCommand(parsed, io);
  }

  if (parsed.command === "mcp") {
    const { runMcpCommand } = await import("./commands/mcp.js");
    return runMcpCommand(parsed, io);
  }

  if (parsed.command === "acp") {
    const { runAcpCommand } = await import("./commands/acp.js");
    return runAcpCommand(parsed, io);
  }

  if (parsed.command === "bench") {
    const { runBenchCommand } = await import("./commands/bench.js");
    return runBenchCommand(parsed, io);
  }

  if (parsed.command === "update") {
    const { runUpdateCommand } = await import("./commands/update.js");
    return runUpdateCommand(parsed, io);
  }

  if (parsed.command === "uninstall") {
    const { runUninstallCommand } = await import("./commands/uninstall.js");
    return runUninstallCommand(parsed, io);
  }

  if (parsed.flags["internal-background-worker"]) {
    const sessionId =
      typeof parsed.flags["internal-background-worker"] === "string"
        ? parsed.flags["internal-background-worker"]
        : (parsed.positionals[0] ?? "");
    const { runInternalBackgroundWorker } = await import("./commands/background.js");
    return runInternalBackgroundWorker(sessionId, parsed, io);
  }

  // If command is not a known subcommand but TTY is active, treat as initial prompt: rylow "prompt"
  if (parsed.command && !KNOWN_COMMANDS.has(parsed.command)) {
    if (isTTY) {
      const prompt = [parsed.command, ...parsed.positionals].join(" ");
      const { runInteractiveApp } = await import("./interactive/app.js");
      return runInteractiveApp({
        prompt,
        io: io as unknown as import("./interactive/types.js").InteractiveAppOptions["io"],
        plain: parsed.flags.plain,
      });
    }
  }

  stdout.write(`Unknown command: ${parsed.command}\nRun 'rylow --help' for usage.\n`);
  return 1;
}

// Auto-run if executed as CLI entry point
const arg1 = process.argv[1];
const isMain =
  typeof arg1 === "string" &&
  (arg1.endsWith("cli.mjs") ||
    arg1.endsWith("cli.js") ||
    arg1.endsWith("cli.ts") ||
    arg1.endsWith("bin/rylow") ||
    arg1.endsWith("bin\\rylow"));

if (isMain) {
  runCli().then((code) => {
    process.exitCode = code;
  });
}
