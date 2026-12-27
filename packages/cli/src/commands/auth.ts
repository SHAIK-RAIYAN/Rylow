import {
  type CredentialManager,
  closestId,
  defaultCredentialManager,
  defaultRegistry,
  KEYCHAIN_UNAVAILABLE_MESSAGE,
  type ProviderRegistry,
  verifyApiKey,
} from "@rylow/ai";
import type { ParsedArgs } from "../args.js";
import type { CliIO } from "../cli.js";
import { applyUserProviderSettings } from "../runtime/settings-io.js";

export function formatAuthHelp(): string {
  return `rylow auth — Credential and authentication management

Usage:
  rylow auth status [provider] [--json]
  rylow auth login <provider> [--with-key-stdin] [--profile <profile>] [--no-verify]
  rylow auth logout [provider|--all] [--profile <profile>]

Commands:
  status [provider]    Display credential status, source (env/keychain/file), and fingerprints
  login <provider>     Store an API key in the OS keychain (or the fallback file).
                       On a terminal the key is read with a masked prompt.
  logout <provider>    Remove stored credentials from keychain and file store
                       (environment variables are never changed)

Flags:
  --with-key-stdin     Read the API key from standard input (alias: --stdin).
                       Never pass the key as an argument: it would be saved in
                       your shell history and visible in the process list.
  --no-verify          Do not check the key against the provider's models endpoint
  --profile <name>     Store/retrieve credential for named profile (default: "default")
  --all                Logout from all providers (keychain and file)
  --json               Output status as JSON
`;
}

export interface AuthCommandOptions {
  registry?: ProviderRegistry | undefined;
  fetchFn?: typeof fetch | undefined;
}

/**
 * Handles 'rylow auth' subcommands.
 */
export async function runAuthCommand(
  args: ParsedArgs,
  io: CliIO & { fetchFn?: typeof fetch | undefined } = {},
  credentialManager: CredentialManager = defaultCredentialManager,
  options: AuthCommandOptions = {},
): Promise<number> {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const stdin = io.stdin ?? process.stdin;
  const registry = options.registry ?? defaultRegistry;
  const fetchFn = options.fetchFn ?? io.fetchFn ?? globalThis.fetch;

  const subCommand = args.positionals[0] || "status";
  const targetProvider = args.positionals[1];

  if (args.flags.help || subCommand === "help") {
    stdout.write(formatAuthHelp());
    return 0;
  }

  // 1. STATUS
  if (subCommand === "status") {
    // Custom providers count too; the list is the providers a model can actually use.
    for (const w of await applyUserProviderSettings(registry)) stderr.write(`Warning: ${w}\n`);
    const providerIds = targetProvider
      ? [targetProvider]
      : registry
          .list()
          .filter((p) => p.id !== "gemini" && p.authType !== "none")
          .map((p) => p.id);
    const statuses = await credentialManager.getStatus(providerIds);
    // A custom provider's own key variable (apiKeyEnv) is not in the built-in table.
    for (const st of statuses) {
      if (st.hasCredential) continue;
      const def = registry.get(st.providerId);
      const fromEnv = def?.apiKeyEnv ? process.env[def.apiKeyEnv] : undefined;
      if (def?.apiKeyEnv && fromEnv) {
        st.hasCredential = true;
        st.source = "env";
        st.sourceDetail = def.apiKeyEnv;
      }
    }
    const keychain = await credentialManager.keychainStatus();

    if (args.flags.json) {
      stdout.write(`${JSON.stringify(statuses, null, 2)}\n`);
    } else {
      stdout.write("Rylow Credential Status:\n");
      if (!keychain.available) stdout.write(`Note: ${KEYCHAIN_UNAVAILABLE_MESSAGE}\n`);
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
    // An extra positional is almost always a key typed on the command line.
    if (args.positionals.length > 2 || typeof args.flags["with-key-stdin"] === "string") {
      stderr.write(
        "Error: Do not pass the API key as an argument (it ends up in shell history and the process list).\n" +
          `Pipe it instead: <key-source> | rylow auth login ${targetProvider} --with-key-stdin\n`,
      );
      return 2;
    }

    for (const w of await applyUserProviderSettings(registry)) stderr.write(`Warning: ${w}\n`);
    const providerId = targetProvider.toLowerCase();
    const def = registry.get(providerId);
    if (!def) {
      const ids = registry.list().map((p) => p.id);
      const suggestion = closestId(providerId, ids);
      stderr.write(
        `Error: Unknown provider '${targetProvider}'.${suggestion ? ` Did you mean '${suggestion}'?` : ""}\n` +
          "Run 'rylow provider list' to see available providers.\n",
      );
      return 2;
    }

    const profile = typeof args.flags.profile === "string" ? args.flags.profile : "default";
    if (profile !== "default") {
      stderr.write(
        "Error: Only the default profile is used when Rylow runs, so a key saved under another profile would never be read.\n",
      );
      return 2;
    }

    let apiKey = "";
    try {
      if (args.flags.stdin || args.flags["with-key-stdin"]) {
        apiKey = await readFromStdin(stdin);
      } else if ((stdin as NodeJS.ReadStream).isTTY) {
        apiKey = await readMaskedKey(
          stdin as NodeJS.ReadStream,
          stderr,
          `API key for ${def.name}: `,
        );
      } else {
        stderr.write(
          `Error: No terminal for a masked prompt. Pipe the key: <key-source> | rylow auth login ${providerId} --with-key-stdin\n`,
        );
        return 2;
      }
    } catch (err) {
      stderr.write(`${(err as Error).message}\n`);
      return 1;
    }

    const trimmed = apiKey.trim();
    if (!trimmed) {
      stderr.write("Error: Provided API key is empty.\n");
      return 1;
    }

    const skipVerify = Boolean(args.flags["no-verify"]) || def.authType === "none";
    if (!skipVerify) {
      const check = await verifyApiKey(def, trimmed, fetchFn);
      if (!check.ok && check.rejected) {
        stderr.write(`Error: ${check.message}. The key was not saved.\n`);
        return 1;
      }
      if (!check.ok) {
        stderr.write(`Warning: ${check.message}. Saving it anyway (use --no-verify to skip).\n`);
      }
    }

    try {
      const result = await credentialManager.store(providerId, trimmed, { profile });
      stdout.write(
        `Successfully saved credential for provider '${providerId}' [profile: ${profile}] to ${result.source}.\nKey fingerprint: ${result.fingerprint}\n`,
      );
      if (result.source === "file") stdout.write(`Note: ${KEYCHAIN_UNAVAILABLE_MESSAGE}\n`);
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
      stdout.write(
        `Logged out from all stored credentials (${delRes.keychain} keychain, ${delRes.file} file entries removed).\n`,
      );
      return 0;
    }

    if (!targetProvider) {
      stderr.write(
        "Error: Missing provider argument for 'rylow auth logout <provider>'. Use '--all' to logout everywhere.\n",
      );
      return 2;
    }

    const removed = await credentialManager.delete(targetProvider, profile);
    const remainingEnv = credentialManager.hasEnvCredential(targetProvider);
    if (!removed.deletedFromKeychain && !removed.deletedFromFile) {
      stderr.write(
        `No saved credential for '${targetProvider}' [profile: ${profile}]. Nothing was removed.\n`,
      );
      if (remainingEnv) {
        stderr.write(`Note: Environment variable ${remainingEnv} is set in your shell.\n`);
      }
      return 1;
    }
    stdout.write(`Credential removed for provider '${targetProvider}' [profile: ${profile}].\n`);

    // Check if an environment variable is still set in the parent shell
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

/**
 * Reads a secret from a TTY in raw mode, echoing "*" per character.
 * Enter submits, Backspace deletes, Ctrl+C / Ctrl+D cancel. Raw mode is
 * always restored.
 */
export function readMaskedKey(
  stdin: NodeJS.ReadStream,
  out: { write: (s: string) => unknown },
  prompt: string,
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let value = "";
    const wasRaw = stdin.isRaw;
    const finish = (err?: Error) => {
      stdin.off("data", onData);
      stdin.setRawMode?.(Boolean(wasRaw));
      stdin.pause();
      out.write("\n");
      if (err) reject(err);
      else resolve(value);
    };
    const onData = (chunk: Buffer | string) => {
      for (const ch of chunk.toString("utf8")) {
        if (ch === "\r" || ch === "\n") return finish();
        if (ch === "\u0003" || ch === "\u0004") return finish(new Error("Login cancelled."));
        if (ch === "\u007f" || ch === "\b") {
          if (value.length > 0) {
            value = value.slice(0, -1);
            out.write("\b \b");
          }
          continue;
        }
        if (ch < " ") continue; // ignore other control characters
        value += ch;
        out.write("*");
      }
    };
    out.write(prompt);
    stdin.setRawMode?.(true);
    stdin.resume();
    stdin.on("data", onData);
  });
}
