import { parseArgs } from "./args.js";
import { type DoctorIO, runDoctor } from "./commands/doctor.js";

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
  doctor              Probe and report terminal capabilities and system diagnostics
  run [prompt]        Run coding agent in headless or interactive mode

Flags:
  -v, --version       Show Rylow version
  -h, --help          Show command help
  --json              Output responses or diagnostics in JSON format
  --plain             Disable colors, animations, and alternate screen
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

  stdout.write(`Unknown command: ${parsed.command}\nRun 'rylow --help' for usage.\n`);
  return 1;
}

// Auto-run if executed as CLI entry point
const isMain =
  Boolean(process.argv[1]) &&
  (process.argv[1]?.endsWith("cli.mjs") ||
    process.argv[1]?.endsWith("cli.js") ||
    process.argv[1]?.endsWith("rylow"));

if (isMain) {
  runCli().then((code) => {
    if (code !== 0) process.exit(code);
  });
}
