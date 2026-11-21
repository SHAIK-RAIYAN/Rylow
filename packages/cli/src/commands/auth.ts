import { type CredentialManager, defaultCredentialManager } from "@rylow/ai";
import type { ParsedArgs } from "../args.js";
import type { CliIO } from "../cli.js";

export function formatAuthHelp(): string {
  return `rylow auth — Credential and authentication management

Usage:
  rylow auth status [provider] [--json]
  rylow auth login <provider> [--stdin] [--profile <profile>] [--no-verify]
  rylow auth logout [provider|--all] [--profile <profile>]

Commands:
  status [provider]    Display credential status, source (env/keychain/file), and fingerprints
  login <provider>     Securely store API key into OS keychain (or fallback file)
  logout <provider>    Remove stored credentials from keychain and file store

Flags:
  --stdin              Read API key from standard input (recommended for scripts)
  --profile <name>     Store/retrieve credential for named profile (default: "default")
  --all                Logout from all providers
  --json               Output status as JSON
`;
}

/**
 * Handles 'rylow auth' subcommands.
 */
export async function runAuthCommand(
  args: ParsedArgs,
  io: CliIO = {},
  credentialManager: CredentialManager = defaultCredentialManager,
): Promise<number> {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const stdin = io.stdin ?? process.stdin;

  const subCommand = args.positionals[0] || "status";
  const targetProvider = args.positionals[1];

  if (args.flags.help || subCommand === "help") {
    stdout.write(formatAuthHelp());
    return 0;
  }

  // 1. STATUS
  if (subCommand === "status") {
    const providerIds = targetProvider ? [targetProvider] : undefined;
    const statuses = await credentialManager.getStatus(providerIds);

    if (args.flags.json) {
      stdout.write(`${JSON.stringify(statuses, null, 2)}\n`);
    } else {
      stdout.write("Rylow Credential Status:\n");
      stdout.write("------------------------------------------------------------\n");
      for (const st of statuses) {
        const sourceStr = st.sourceDetail || st.source;
        const statusLabel = st.hasCredential
          ? `[OK] (${sourceStr}) ${st.fingerprint || ""}`
          : "[MISSING] (none)";
        stdout.write(`  ${st.providerId.padEnd(16)} : ${statusLabel}\n`);
      }
      stdout.write("------------------------------------------------------------\n");
    }

    if (targetProvider) {
      const match = statuses.find(
        (s) => s.providerId.toLowerCase() === targetProvider.toLowerCase(),
      );
      return match?.hasCredential ? 0 : 1;
    }

    const anyConfigured = statuses.some((s) => s.hasCredential);
    return anyConfigured ? 0 : 1;
  }

  // 2. LOGIN
  if (subCommand === "login") {
    if (!targetProvider) {
      stderr.write("Error: Missing provider argument for 'rylow auth login <provider>'.\n");
      return 2;
    }

    const profile = typeof args.flags.profile === "string" ? args.flags.profile : "default";

    let apiKey = "";

    if (args.flags.stdin) {
      // Read key from stdin
      apiKey = await readFromStdin(stdin);
    } else if (typeof args.flags["with-key-stdin"] === "string") {
      apiKey = args.flags["with-key-stdin"];
    } else {
      stderr.write(
        "Interactive masked input is only supported in TUI. Use '--stdin' to pass API key via stdin.\n",
      );
      return 2;
    }

    const trimmed = apiKey.trim();
    if (!trimmed) {
      stderr.write("Error: Provided API key is empty.\n");
      return 1;
    }

    try {
      const result = await credentialManager.store(targetProvider, trimmed, {
        profile,
      });
      stdout.write(
        `Successfully saved credential for provider '${targetProvider}' [profile: ${profile}] to ${result.source}.\nKey fingerprint: ${result.fingerprint}\n`,
      );
      return 0;
    } catch (err: unknown) {
      stderr.write(`Failed to store credential: ${(err as Error).message}\n`);
      return 1;
    }
  }

  // 3. LOGOUT
  if (subCommand === "logout") {
    const isAll = Boolean(args.flags.all) || targetProvider === "--all";
    const profile = typeof args.flags.profile === "string" ? args.flags.profile : "default";

    if (isAll) {
      const delRes = await credentialManager.deleteAll();
      stdout.write(`Logged out from all stored credentials (${delRes.count} entries removed).\n`);
      return 0;
    }

    if (!targetProvider) {
      stderr.write(
        "Error: Missing provider argument for 'rylow auth logout <provider>'. Use '--all' to logout everywhere.\n",
      );
      return 2;
    }

    await credentialManager.delete(targetProvider, profile);
    stdout.write(`Credential removed for provider '${targetProvider}' [profile: ${profile}].\n`);

    // Check if an environment variable is still set in the parent shell
    const remainingEnv = credentialManager.hasEnvCredential(targetProvider);
    if (remainingEnv) {
      stdout.write(`Note: Environment variable ${remainingEnv} is still set in your shell.\n`);
    }

    return 0;
  }

  stderr.write(`Unknown auth subcommand: '${subCommand}'. Run 'rylow auth --help' for usage.\n`);
  return 1;
}

function readFromStdin(stream: NodeJS.ReadableStream): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let data = "";
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => {
      data += chunk;
    });
    stream.on("end", () => {
      resolve(data);
    });
    stream.on("error", (err) => {
      reject(err);
    });
  });
}
