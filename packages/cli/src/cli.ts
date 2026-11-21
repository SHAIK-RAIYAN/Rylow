import { parseArgs } from "./args.js";
import { runAuthCommand } from "./commands/auth.js";
import { type DoctorIO, runDoctor } from "./commands/doctor.js";
import { runProviderCommand } from "./commands/provider.js";

export const CLI_NAME = "rylow";
export const CLI_VERSION = "0.0.0";
export const RYLOW_VERSION = CLI_VERSION;

export interface CliIO extends DoctorIO {
  stdin?: NodeJS.ReadableStream | undefined;
}

export function formatHelp(): string {
  return `Rylow — Fast, Beautiful, Resilient Terminal AI Coding Agent

Usage:
  rylow [command] [flags]

Commands:
  auth [status|login|logout] Manage API keys, credentials, and OS keychain storage
  doctor                     Probe and report terminal capabilities and system diagnostics
  provider [list]            Inspect and list configured AI LLM providers and endpoints
  run [prompt]               Run coding agent in headless or interactive mode

Flags:
  -v, --version              Show Rylow version
  -h, --help                 Show command help
  --json                     Output responses or diagnostics in JSON format
  --plain                    Disable colors, animations, and alternate screen
`;
}

/**
 * Main CLI execution router
 */
export async function runCli(
  rawArgs: string[] = process.argv.slice(2),
  io: CliIO = {},
): Promise<number> {
  const stdout = io.stdout ?? process.stdout;
  const parsed = parseArgs(rawArgs);

  if (parsed.flags.version || parsed.command === "version") {
    stdout.write(`rylow ${RYLOW_VERSION}\n`);
    return 0;
  }

  if (parsed.flags.help || parsed.command === "help" || (!parsed.command && rawArgs.length === 0)) {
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
