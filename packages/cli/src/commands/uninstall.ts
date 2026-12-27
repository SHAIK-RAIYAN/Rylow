import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { CredentialManager, PROVIDER_ENV_VARS } from "@rylow/ai";
import type { ParsedArgs } from "../args.js";
import type { CliIO } from "../cli.js";
import { detectInstallMethod } from "../update/checker.js";

export interface UninstallSummary {
  dryRun: boolean;
  purgedCredentials: boolean;
  credentialsDeletedCount: number;
  rylowHome: string;
  removedPaths: string[];
  preservedPaths: string[];
  packageManagerCommand: string;
}

const UNINSTALL_COMMANDS: Record<string, string> = {
  "bun-global": "bun remove -g @rylow-ai/cli",
  "pnpm-global": "pnpm remove -g @rylow-ai/cli",
  "yarn-global": "yarn global remove @rylow-ai/cli",
  volta: "volta uninstall @rylow-ai/cli",
  "project-local": "npm uninstall @rylow-ai/cli",
};

/**
 * Handles `rylow uninstall [--purge] [--dry-run] [--yes] [--json]` CLI command.
 * --purge deletes saved data, so it needs --yes (or a typed yes on a terminal).
 */
export async function runUninstallCommand(args: ParsedArgs, io: CliIO = {}): Promise<number> {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const env = io.env ?? process.env;
  const rylowHome = env.RYLOW_HOME
    ? path.resolve(env.RYLOW_HOME)
    : path.join(os.homedir(), ".rylow");

  const isPurge = Boolean(args.flags.purge);
  const isDryRun = Boolean(args.flags["dry-run"]);
  const isJson = Boolean(args.flags.json);

  const installInfo = detectInstallMethod();
  // npx and bunx runs install nothing, so there is nothing to uninstall.
  const ephemeral = installInfo.method === "npx" || installInfo.method === "bunx";
  const uninstallCmd = UNINSTALL_COMMANDS[installInfo.method] ?? "npm uninstall -g @rylow-ai/cli";

  const removedPaths: string[] = [];
  const preservedPaths: string[] = ["<project>/.rylow (project-level settings untouched)"];
  let deletedCredsCount = 0;

  if (isPurge && !isDryRun && !args.flags.yes) {
    const stdin = io.stdin ?? process.stdin;
    const hasTty = Boolean((stdin as unknown as { isTTY?: boolean }).isTTY);
    if (!hasTty || isJson) {
      stderr.write(
        "Refusing to delete saved credentials, sessions and caches without confirmation.\n" +
          "Run 'rylow uninstall --purge --dry-run' to preview, or add --yes to delete.\n",
      );
      return 1;
    }
    const readline = await import("node:readline/promises");
    const rl = readline.createInterface({ input: stdin, output: process.stderr });
    const answer = await rl.question(
      `Delete saved credentials, sessions and caches in ${rylowHome}? [y/N] `,
    );
    rl.close();
    if (!/^y(es)?$/i.test(answer.trim())) {
      stderr.write("Cancelled. Nothing was deleted.\n");
      return 1;
    }
  }

  if (isPurge) {
    const credManager = new CredentialManager({ rylowHome });

    // 1. Delete credentials (keychain entries and the credentials file). The count is what was
    // really removed; a dry run counts nothing.
    if (!isDryRun) {
      for (const providerId of Object.keys(PROVIDER_ENV_VARS)) {
        try {
          await credManager.delete(providerId);
        } catch {
          // ignore individual delete failure
        }
      }
      try {
        const clearRes = await credManager.deleteAll();
        deletedCredsCount = clearRes.count;
      } catch {
        // A file it refuses to read (for example world-readable) is still removed in step 2:
        // purging must not depend on the file being readable.
      }
    }

    // 2. Remove global cache and state in the Rylow home folder
    const targetsToRemove = [
      path.join(rylowHome, "cache"),
      path.join(rylowHome, "credentials.json"),
      path.join(rylowHome, "sessions"),
      path.join(rylowHome, "audit.jsonl"),
      // The recall index holds session text; checkpoints hold file contents.
      path.join(rylowHome, "index.db"),
      path.join(rylowHome, "index.db-wal"),
      path.join(rylowHome, "index.db-shm"),
      path.join(rylowHome, "checkpoints"),
    ];

    for (const target of targetsToRemove) {
      try {
        const stat = await fs.stat(target).catch(() => null);
        if (stat) {
          removedPaths.push(target);
          if (!isDryRun) {
            await fs.rm(target, { recursive: true, force: true });
          }
        }
      } catch {
        // ignore removal error
      }
    }
  }

  const summary: UninstallSummary = {
    dryRun: isDryRun,
    purgedCredentials: isPurge && !isDryRun,
    credentialsDeletedCount: deletedCredsCount,
    rylowHome,
    removedPaths,
    preservedPaths,
    packageManagerCommand: uninstallCmd,
  };

  if (isJson) {
    stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    return 0;
  }

  stdout.write("=== Rylow Uninstall Cleanup ===\n\n");
  if (isDryRun) {
    stdout.write("[DRY RUN] No files or credentials were deleted.\n\n");
  }

  if (isPurge) {
    stdout.write(
      isDryRun
        ? "Would remove saved credentials and API keys.\n"
        : `Purged saved credentials and API keys: ${deletedCredsCount} entries removed.\n`,
    );
    if (removedPaths.length > 0) {
      stdout.write(
        isDryRun ? "Would clean global directories:\n" : "Cleaned global directories:\n",
      );
      for (const p of removedPaths) {
        stdout.write(`  - ${p}\n`);
      }
    }
    stdout.write("Preserved project directories:\n");
    for (const p of preservedPaths) {
      stdout.write(`  - ${p}\n`);
    }
    stdout.write("\n");
  } else {
    stdout.write(
      "Global configuration and credentials preserved. Use 'rylow uninstall --purge' to wipe saved credentials and sessions.\n\n",
    );
  }

  if (ephemeral) {
    stdout.write(
      "Rylow was started with npx or bunx, so nothing is installed. The package cache clears itself.\n\n",
    );
    return 0;
  }
  stdout.write("To completely remove the @rylow-ai/cli binary, run:\n\n");
  stdout.write(`  ${uninstallCmd}\n\n`);
  return 0;
}
