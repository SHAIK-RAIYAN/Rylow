import { type ApprovalMode, isRylowError, RYLOW_VERSION } from "@rylow/protocol";
import { type ParsedArgs, parseArgs } from "./args.js";
import { runAuthCommand } from "./commands/auth.js";
import { type DoctorIO, runDoctor } from "./commands/doctor.js";
import { runProviderCommand } from "./commands/provider.js";
import { loadWorkspaceDotenv } from "./runtime/dotenv.js";
import { installSqliteWarningFilter } from "./warnings.js";

export const CLI_NAME = "rylow";
export const CLI_VERSION: string = RYLOW_VERSION;
export { RYLOW_VERSION };

export interface CliIO extends DoctorIO {
  stdin?: NodeJS.ReadableStream | undefined;
  cwd?: (() => string) | undefined;
}

export function formatHelp(): string {
  return `Rylow: a terminal coding agent. Describe a change; it reads, edits and runs your project, and asks before risky steps.

Usage:
  rylow                      Start the interactive app
  rylow "fix the tests"      Start with a first prompt
  rylow run "<prompt>"       Run once without the interface (scripts, CI)
  rylow <command> --help     Help for one command

Common flags:
  -p "<prompt>"              Run once and print the answer
  --model <provider/model>   Model to use, e.g. google/gemini-2.5-flash
  --mode <mode>              Approval mode: ask, plan, auto-edit, auto, yolo
  --effort <level>           Reasoning effort: minimal, low, medium, high, max
  --theme <name>             Color theme: auto, dark, light, safe, nord, ...
  --yes                      (run) Approve actions without asking
  --json                     Output responses or diagnostics as JSON
  --stream                   (run --json) Also print live text deltas
  --stdin                    (run) Add piped input to the prompt
  --background               (run) Run detached; see 'rylow resume'
  --cwd <dir>                Work in another folder
  --plain                    No colors, animation or boxes (screen readers)
  --ascii                    Draw with plain ASCII characters only
  --no-alt-screen            Draw in the normal scrollback, not fullscreen
  -v, --version              Show the version
  -h, --help                 Show this help

Commands:
  run [prompt]               Run the agent once, or in the background (--background)
  resume [session-id]        Resume a previous session
  auth [status|login|logout] Manage API keys and credentials
  provider [list]            List and test AI providers
  model [list|info|set|refresh] Inspect and choose models
  mcp [list|add|remove|test|import|presets] Manage MCP servers
  skills [list|install|remove|update|trust|block|validate] Manage agent skills
  completion <bash|zsh|fish|powershell> Print a shell completion script
  acp                        Run as an Agent Client Protocol server over stdio
  bench [list|ci|<suite>]    Run offline benchmark suites
  update [--check]           Check for a newer release (--force, --json)
  uninstall [--purge]        Show uninstall steps, optionally remove saved data (--dry-run, --yes)
  doctor                     Check the terminal and system setup

A prompt that starts with "-":  rylow run -- "- add docs"
`;
}

/** Help for one command: what it does and how to call it. */
const COMMAND_HELP: Record<string, string> = {
  run: `rylow run [prompt] [flags]

Run the agent once without the interface and print the answer.

  --stdin          Read the prompt (or extra context) from piped input
  --background     Start a detached session and print its id
  --model <id>     Model to use
  --mode <mode>    Approval mode: ask, plan, auto-edit, auto, yolo
  --effort <level> Reasoning effort
  --yes            Approve actions without asking
  --json           JSON events instead of text (--stream adds streamed text)
`,
  resume: `rylow resume [session-id]

Continue a previous session in the interactive app, or attach to a background one.
Without an id, the latest session of this folder is used (--last).
`,
  provider: `rylow provider [list|show|test|add|remove] [id]

List the AI providers, show one, or test that its endpoint answers.
  rylow provider test <id> [--allow-paid] [--json] [--model <name>]
`,
  model: `rylow model [list|info|set|refresh]

Inspect the model catalog and choose the default model.
  rylow model list           Models by provider
  rylow model info <id>      Details of one model
  rylow model set <id>       Make a model the default
  rylow model refresh        Update the catalog from the providers
`,
  skills: `rylow skills [list|install|remove|update|trust|block|validate] [name]

Manage agent skills (reusable instructions the agent can load).
`,
  completion: `rylow completion <bash|zsh|fish|powershell>

Print a shell completion script to source from your shell profile.
`,
  acp: `rylow acp

Run Rylow as an Agent Client Protocol server over stdio, for editors that speak ACP.
`,
  bench: `rylow bench [list|ci|<suite>]

Run the benchmark suites. By default they are offline and never call a model.

  rylow bench swe-mini            Replay the golden traces through the real agent loop
  rylow bench edit                Same for the edit suite
  --model ollama/<name>           Run the tasks against a real local or free model
  --task a,b  --runs N            Pick tasks; repeat each N times
  --record <dir>                  Save the model stream as a redacted golden trace
  --baseline <file> --out <file>  Compare with, or save, a result (noise bands apply)
  --metrics-dir <dir>             Where run metrics go (live runs: ~/.rylow/metrics)
`,
  update: `rylow update [--check]

Check whether a newer release is available (--check prints only the result).
`,
  uninstall: `rylow uninstall [--purge]

Show how to remove Rylow; --purge also removes saved settings and sessions.
`,
  doctor: `rylow doctor [--json]

Check the terminal (colors, unicode, keyboard) and the system setup.
`,
};

/** Commands that print their own, more detailed help for --help. */
const SELF_DOCUMENTED = new Set(["auth", "mcp"]);

/** Edit distance counting a swap of two adjacent letters as one edit. */
export function editDistance(a: string, b: string): number {
  const rows: number[][] = [];
  for (let x = 0; x <= a.length; x++) {
    rows.push(Array.from({ length: b.length + 1 }, (_, y) => (x === 0 ? y : y === 0 ? x : 0)));
  }
  const at = (x: number, y: number): number => rows[x]?.[y] ?? 0;
  for (let x = 1; x <= a.length; x++) {
    for (let y = 1; y <= b.length; y++) {
      const cost = a[x - 1] === b[y - 1] ? 0 : 1;
      let v = Math.min(at(x - 1, y) + 1, at(x, y - 1) + 1, at(x - 1, y - 1) + cost);
      if (x > 1 && y > 1 && a[x - 1] === b[y - 2] && a[x - 2] === b[y - 1]) {
        v = Math.min(v, at(x - 2, y - 2) + 1);
      }
      (rows[x] as number[])[y] = v;
    }
  }
  return at(a.length, b.length);
}

/**
 * The known command a lone word was probably meant to be, or undefined. Only a
 * single lowercase word that is one edit away (two for long words) counts, so
 * ordinary prompts such as "hello" never match.
 */
export function suggestCommand(word: string, known: Iterable<string>): string | undefined {
  if (!/^[a-z][a-z-]{2,}$/.test(word)) return undefined;
  const limit = word.length >= 6 ? 2 : 1;
  let best: { name: string; distance: number } | undefined;
  for (const name of known) {
    if (name.startsWith("__")) continue;
    const distance = editDistance(word, name);
    if (distance > 0 && distance <= limit && (!best || distance < best.distance)) {
      best = { name, distance };
    }
  }
  return best?.name;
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
    // Provider keys only: a workspace .env may not set RYLOW_*, NODE_*, PATH and the like.
    loadWorkspaceDotenv(process.cwd());
  }

  const stdout = io.stdout ?? process.stdout;
  const env = io.env ?? process.env;
  const isTTY = Boolean(
    env.RYLOW_TEST_TTY === "1" || (stdout as unknown as { isTTY?: boolean }).isTTY,
  );
  // Everything after "--" is prompt text, even when it starts with "-".
  const dashIdx = rawArgs.indexOf("--");
  const afterDashes = dashIdx >= 0 ? rawArgs.slice(dashIdx + 1) : [];
  const parsed = parseArgs(dashIdx >= 0 ? rawArgs.slice(0, dashIdx) : rawArgs);
  const forcedPrompt = afterDashes.length > 0 ? afterDashes.join(" ") : undefined;
  if (forcedPrompt !== undefined && !parsed.command && parsed.flags.p === undefined) {
    // rylow -- "- add docs": the prompt goes to the interactive app (or a headless run without a TTY).
    parsed.command = "run";
  }

  if (parsed.flags.version || parsed.command === "version") {
    stdout.write(`rylow ${RYLOW_VERSION}\n`);
    return 0;
  }

  if (parsed.flags.help || parsed.command === "help") {
    // rylow <command> --help: that command's help, never the global one.
    const topic = parsed.command === "help" ? parsed.positionals[0] : parsed.command;
    if (topic && topic !== "help") {
      if (SELF_DOCUMENTED.has(topic) && parsed.flags.help) {
        const route = COMMAND_ROUTES[topic];
        if (route) return route(parsed, io);
      }
      const text = COMMAND_HELP[topic];
      if (text) {
        stdout.write(text);
        return 0;
      }
    }
    stdout.write(formatHelp());
    return 0;
  }

  // The detached worker is `rylow run --internal-background-worker <id>`; it must be
  // routed before the foreground `run` path below.
  if (parsed.flags["internal-background-worker"]) {
    const flag = parsed.flags["internal-background-worker"];
    const sessionId = typeof flag === "string" ? flag : (parsed.positionals[0] ?? "");
    const { runInternalBackgroundWorker } = await import("./commands/background.js");
    return runInternalBackgroundWorker(sessionId, parsed, io);
  }

  // Headless runner: rylow run "prompt" or rylow -p "prompt"
  if (parsed.command === "run" || parsed.flags.p !== undefined) {
    if (parsed.flags.background) {
      const { runBackgroundSession } = await import("./commands/background.js");
      return runBackgroundSession(parsed, io);
    }
    let prompt =
      forcedPrompt !== undefined
        ? forcedPrompt
        : typeof parsed.flags.p === "string"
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
      handleSignals: true,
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
            noAltScreen: Boolean(parsed.flags["no-alt-screen"]),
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

  // A lone word that is a typo of a command ("rylow modle") must not start a paid run.
  if (parsed.command && parsed.positionals.length === 0 && !KNOWN_COMMANDS.has(parsed.command)) {
    const guess = suggestCommand(parsed.command, KNOWN_COMMANDS);
    if (guess) {
      const word = [parsed.command, ...parsed.positionals].join(" ");
      (io.stderr ?? process.stderr).write(
        `Unknown command: ${parsed.command}\nDid you mean 'rylow ${guess}'? To use it as a prompt instead: rylow run "${word}"\n`,
      );
      return 2;
    }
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
            noAltScreen: Boolean(parsed.flags["no-alt-screen"]),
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

  const word = [parsed.command, ...parsed.positionals].join(" ");
  (io.stderr ?? process.stderr).write(
    `Unknown command: ${parsed.command}\nRun 'rylow --help' for usage, or send it as a prompt: rylow run "${word}"\n`,
  );
  return 2;
}

// Auto-run if executed as CLI entry point
const arg1 = process.argv[1];
// The entry file of this package, not any script that happens to end in cli.js.
const isMain =
  typeof arg1 === "string" &&
  (/(^|[\\/])@rylow-ai[\\/]cli[\\/]dist[\\/]cli\.mjs$/.test(arg1) ||
    /(^|[\\/])packages[\\/]cli[\\/](dist|src)[\\/]cli\.(m?js|ts)$/.test(arg1) ||
    /(^|[\\/])dist[\\/]cli\.mjs$/.test(arg1) ||
    /(^|[\\/])bin[\\/]rylow(\.cmd|\.js)?$/.test(arg1));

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
