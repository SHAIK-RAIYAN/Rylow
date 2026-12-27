export interface ParsedArgs {
  command?: string | undefined;
  flags: {
    version: boolean;
    help: boolean;
    json: boolean;
    plain: boolean;
    verbose: boolean;
    [key: string]: boolean | string | undefined;
  };
  positionals: string[];
}

const BOOLEAN_FLAGS = new Set([
  "version",
  "help",
  "json",
  "plain",
  "ascii",
  "no-alt-screen",
  "verbose",
  "background",
  "yes",
  "last",
  "allow-background",
  "stdin",
  "stream",
  "with-key-stdin",
  "allow-insecure",
  "verify",
  "no-verify",
  "all-projects",
  "all",
  "trust",
  "check",
  "force",
  "dry-run",
  "purge",
  "oauth",
  "offline",
  "allow-paid",
  "no-update-check",
]);

/**
 * Lightweight zero-dependency argument parser for Rylow CLI
 */
export function parseArgs(rawArgs: string[]): ParsedArgs {
  const flags: ParsedArgs["flags"] = {
    version: false,
    help: false,
    json: false,
    plain: false,
    verbose: false,
  };
  const positionals: string[] = [];

  let i = 0;
  while (i < rawArgs.length) {
    const arg = rawArgs[i];
    if (!arg) {
      i++;
      continue;
    }

    if (arg === "--version" || arg === "-v") {
      flags.version = true;
    } else if (arg === "--help" || arg === "-h") {
      flags.help = true;
    } else if (arg === "--json") {
      flags.json = true;
    } else if (arg === "--plain") {
      flags.plain = true;
    } else if (arg === "--verbose") {
      flags.verbose = true;
    } else if (arg.startsWith("--")) {
      const eqIdx = arg.indexOf("=");
      if (eqIdx !== -1) {
        const key = arg.slice(2, eqIdx);
        const val = arg.slice(eqIdx + 1);
        flags[key] = val;
      } else {
        const key = arg.slice(2);
        if (BOOLEAN_FLAGS.has(key)) {
          flags[key] = true;
        } else {
          const nextArg = rawArgs[i + 1];
          if (nextArg && !nextArg.startsWith("-")) {
            flags[key] = nextArg;
            i++;
          } else {
            flags[key] = true;
          }
        }
      }
    } else if (arg === "-p" || arg.startsWith("-p=")) {
      if (arg.startsWith("-p=")) {
        flags.p = arg.slice(3);
      } else {
        const nextArg = rawArgs[i + 1];
        if (nextArg && !nextArg.startsWith("-")) {
          flags.p = nextArg;
          i++;
        } else {
          flags.p = true;
        }
      }
    } else if (arg.startsWith("-")) {
      for (const char of arg.slice(1)) {
        if (char === "v") flags.version = true;
        else if (char === "h") flags.help = true;
        else flags[char] = true;
      }
    } else {
      positionals.push(arg);
    }
    i++;
  }

  const command = positionals[0];
  const commandArgs = positionals.slice(1);

  return {
    command,
    flags,
    positionals: commandArgs,
  };
}
