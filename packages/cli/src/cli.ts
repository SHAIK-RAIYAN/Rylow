import { type ApprovalMode, isRylowError, RYLOW_VERSION } from "@rylow/protocol";
import { type ParsedArgs, parseArgs } from "./args.js";
import { runAuthCommand } from "./commands/auth.js";
import { type DoctorIO, runDoctor } from "./commands/doctor.js";
import { runProviderCommand } from "./commands/provider.js";
import { installSqliteWarningFilter } from "./warnings.js";

export const CLI_NAME = "rylow";
export const CLI_VERSION: string = RYLOW_VERSION;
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
  run [prompt]               Run coding agent in headless or interactive mode
  run --background [prompt]  Start a detached background session
  resume [session-id]        Resume a previous session, or attach to a running background one
  auth [status|login|logout] Manage API keys, credentials, and OS keychain storage
  provider [list]            Inspect and list configured AI LLM providers and endpoints
  model [list|info|set|refresh] Inspect, select, and refresh AI model catalog
  mcp [list|add|remove|test|import|presets] Manage MCP servers
  skills [list|install|remove|update|trust|block|validate] Manage agent skills
  completion <bash|zsh|fish|powershell> Print a shell completion script
  acp                        Run as an Agent Client Protocol (ACP) server over stdio
  bench [list|ci|<suite>]    Run offline benchmark suites
  update [--check]           Check for a newer Rylow release
  uninstall [--purge]        Show uninstall steps and optionally remove saved data
  doctor                     Probe and report terminal capabilities and system diagnostics

Flags:
  -v, --version              Show Rylow version
  -h, --help                 Show command help
  --json                     Output responses or diagnostics in JSON format
  --stdin                    (run) Read the prompt text from piped stdin
  --stream                   (run --json) Also emit assistant.delta events
  --plain                    Disable colors, animations, and alternate screen
  --ascii                    Draw with plain ASCII characters only
`;
}

type CommandRoute = (parsed: ParsedArgs, io: CliIO) => Promise<number>;

/**
 * Every subcommand the router handles. Shell completion (commands/registry.ts)
 * is checked against this table by a test, so it can never offer a command that
 * has no handler.
 */
export const COMMAND_ROUTES: Record<string, CommandRoute> = {
  doctor: (parsed, io) => runDoctor(parsed, io),
  auth: (parsed, io) => runAuthCommand(parsed, io),
  provider: (parsed, io) => runProviderCommand(parsed, io),
  model: async (parsed, io) => (await import("./commands/model.js")).runModelCommand(parsed, io),
  resume: async (parsed, io) => (await import("./commands/resume.js")).runResumeCommand(parsed, io),
  completion: async (parsed, io) =>
    (await import("./commands/completion.js")).runCompletionCommand(parsed, io),
  __complete: async (parsed, io) =>
    (await import("./commands/completion.js")).runCompleteHiddenCommand(parsed, io),
  skills: async (parsed, io) => (await import("./commands/skills.js")).runSkillsCommand(parsed, io),
  mcp: async (parsed, io) => (await import("./commands/mcp.js")).runMcpCommand(parsed, io),
  acp: async (parsed, io) => (await import("./commands/acp.js")).runAcpCommand(parsed, io),
  bench: async (parsed, io) => (await import("./commands/bench.js")).runBenchCommand(parsed, io),
  update: async (parsed, io) => (await import("./commands/update.js")).runUpdateCommand(parsed, io),
  uninstall: async (parsed, io) =>
    (await import("./commands/uninstall.js")).runUninstallCommand(parsed, io),
};

/** Words that are commands but are not routed through COMMAND_ROUTES. */
const BUILT_IN_COMMANDS = ["run", "version", "help"];
const KNOWN_COMMANDS = new Set([...Object.keys(COMMAND_ROUTES), ...BUILT_IN_COMMANDS]);

const MODE_NAMES: readonly ApprovalMode[] = ["plan", "ask", "auto-edit", "auto", "yolo"];

/** Reads all of a piped stdin as text; refuses an interactive terminal (it would wait forever). */
async function readStdinText(stream: NodeJS.ReadableStream | undefined): Promise<string> {
  const input = stream ?? process.stdin;
  if ((input as unknown as { isTTY?: boolean }).isTTY) {
    throw new Error(
      '--stdin needs piped input, for example: cat notes.txt | rylow run --stdin "summarize"',
    );
  }
  const MAX_BYTES = 8 * 1024 * 1024;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of input) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : Buffer.from(chunk as Uint8Array);
    size += buf.length;
    if (size > MAX_BYTES) throw new Error("--stdin input is larger than 8 MB");
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Runs the TUI, turning startup configuration errors (e.g. an invalid --mode)
 * into a message on stderr and exit code 2 instead of an unhandled rejection.
 */
async function runInteractiveSafely(run: () => Promise<number>, io: CliIO): Promise<number> {
  try {
    return await run();
  } catch (err) {
    if (!isRylowError(err)) throw err;
    (io.stderr ?? process.stderr).write(`Error: ${err.userMessage}\n`);
    return 2;
  }
}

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
    let prompt =
      typeof parsed.flags.p === "string"
        ? parsed.flags.p
        : [parsed.command === "run" ? "" : parsed.command, ...parsed.positionals]
            .filter(Boolean)
            .join(" ");
    const stderr = io.stderr ?? process.stderr;
    const modeFlag = parsed.flags.mode;
    if (modeFlag !== undefined && !MODE_NAMES.includes(modeFlag as ApprovalMode)) {
      stderr.write(`Error: invalid --mode '${String(modeFlag)}'. Valid modes: ${MODE_NAMES.join(", ")}
`);
      return 2;
    }
    if (parsed.flags.stdin) {
      try {
        const piped = await readStdinText(io.stdin);
        prompt = prompt.trim()
          ? `${prompt}

${piped}`
          : piped;
      } catch (err) {
        stderr.write(`Error: ${(err as Error).message}
`);
        return 2;
      }
    }
    const { runHeadless } = await import("./headless/runner.js");
    const res = await runHeadless({
      prompt,
      json: parsed.flags.json,
      streamDeltas: Boolean(parsed.flags.stream),
      yes: Boolean(parsed.flags.yes),
      mode: typeof modeFlag === "string" ? (modeFlag as ApprovalMode) : undefined,
      model: typeof parsed.flags.model === "string" ? parsed.flags.model : undefined,
      effort: typeof parsed.flags.effort === "string" ? parsed.flags.effort : undefined,
      io,
    });
    return res.exitCode;
  }

  // Interactive TUI when no subcommand is provided (e.g. rylow, rylow --theme tokyo-night, rylow --model ...)
  if (!parsed.command) {
    if (isTTY) {
      const { runInteractiveApp } = await import("./interactive/app.js");
      return runInteractiveSafely(
        () =>
          runInteractiveApp({
            io: io as unknown as import("./interactive/types.js").InteractiveAppOptions["io"],
            plain: parsed.flags.plain,
            ascii: Boolean(parsed.flags.ascii),
            theme: typeof parsed.flags.theme === "string" ? parsed.flags.theme : undefined,
            model: typeof parsed.flags.model === "string" ? parsed.flags.model : undefined,
            effort: typeof parsed.flags.effort === "string" ? parsed.flags.effort : undefined,
            mode:
              typeof parsed.flags.mode === "string"
                ? (parsed.flags.mode as import("@rylow/protocol").ApprovalMode)
                : undefined,
          }),
        io,
      );
    }
    stdout.write(formatHelp());
    return 0;
  }

  const route = parsed.command ? COMMAND_ROUTES[parsed.command] : undefined;
  if (route) return route(parsed, io);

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
      return runInteractiveSafely(
        () =>
          runInteractiveApp({
            prompt,
            io: io as unknown as import("./interactive/types.js").InteractiveAppOptions["io"],
            plain: parsed.flags.plain,
            ascii: Boolean(parsed.flags.ascii),
            theme: typeof parsed.flags.theme === "string" ? parsed.flags.theme : undefined,
            model: typeof parsed.flags.model === "string" ? parsed.flags.model : undefined,
            effort: typeof parsed.flags.effort === "string" ? parsed.flags.effort : undefined,
            mode:
              typeof parsed.flags.mode === "string"
                ? (parsed.flags.mode as ApprovalMode)
                : undefined,
          }),
        io,
      );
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

/** runCli that never rejects: an escaped error becomes a concise message and exit code 1. */
export async function runCliSafely(
  rawArgs: string[] = process.argv.slice(2),
  io: CliIO = {},
): Promise<number> {
  try {
    return await runCli(rawArgs, io);
  } catch (err) {
    const { reportFatal } = await import("./fatal.js");
    return reportFatal(err, io);
  }
}

if (isMain) {
  installSqliteWarningFilter();
  runCliSafely().then((code) => {
    process.exitCode = code;
  });
}
