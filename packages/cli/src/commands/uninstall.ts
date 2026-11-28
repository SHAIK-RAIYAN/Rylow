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

/**
 * Handles `rylow uninstall [--purge] [--dry-run] [--yes] [--json]` CLI command.
 * Normative reference: docs/blueprint/product/INSTALLATION_AND_RELEASE.md §6
 */
export async function runUninstallCommand(args: ParsedArgs, io: CliIO = {}): Promise<number> {
  const stdout = io.stdout ?? process.stdout;
  const rylowHome = io.env?.RYLOW_HOME ?? path.join(os.homedir(), ".rylow");

  const isPurge = Boolean(args.flags.purge);
  const isDryRun = Boolean(args.flags["dry-run"]);
  const isJson = Boolean(args.flags.json);

  const installInfo = detectInstallMethod();
  let uninstallCmd = "npm uninstall -g @rylow-ai/cli";
  if (installInfo.method === "bun-global") {
    uninstallCmd = "bun remove -g @rylow-ai/cli";
  }

  const removedPaths: string[] = [];
  const preservedPaths: string[] = ["<project>/.rylow (project-level settings untouched)"];
  let deletedCredsCount = 0;

  if (isPurge) {
    const credManager = new CredentialManager({ rylowHome });

    // 1. Delete credentials in keychain for known providers
    for (const providerId of Object.keys(PROVIDER_ENV_VARS)) {
      if (!isDryRun) {
        try {
          await credManager.delete(providerId);
        } catch {
          // ignore individual delete failure
        }
      }
    }

    // 2. Clear credentials file
    if (!isDryRun) {
      const clearRes = await credManager.deleteAll();
      deletedCredsCount = clearRes.count;
    } else {
      deletedCredsCount = 1;
    }

    // 3. Remove global cache and state directories in ~/.rylow
    const targetsToRemove = [
      path.join(rylowHome, "cache"),
      path.join(rylowHome, "credentials.json"),
      path.join(rylowHome, "sessions"),
      path.join(rylowHome, "audit.jsonl"),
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
    purgedCredentials: isPurge,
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
    stdout.write(`Purged saved credentials and API keys: ${deletedCredsCount} entries removed.\n`);
    if (removedPaths.length > 0) {
      stdout.write("Cleaned global directories:\n");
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

  stdout.write("To completely remove the @rylow-ai/cli binary, run:\n\n");
  stdout.write(`  ${uninstallCmd}\n\n`);
  return 0;
}
