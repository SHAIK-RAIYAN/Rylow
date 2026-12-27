import type { ParsedArgs } from "../args.js";
import type { CliIO } from "../cli.js";
import { checkForUpdate, detectInstallMethod } from "../update/checker.js";

/**
 * Handles `rylow update [--check] [--force] [--json]` CLI command.
 * Prints the install command for the detected package manager; it never installs anything.
 * Exit codes: 0 checked (or offline by choice), 1 the registry could not be read.
 * Normative reference: docs/blueprint/product/INSTALLATION_AND_RELEASE.md §5
 */
export async function runUpdateCommand(args: ParsedArgs, io: CliIO = {}): Promise<number> {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;

  const isCheckOnly = Boolean(args.flags.check);
  const isJson = Boolean(args.flags.json);

  // An explicit `rylow update` always asks the registry; only the background notice uses the cache.
  const updateInfo = await checkForUpdate({ force: true });
  const channel = updateInfo.currentVersion.includes("-") ? "next" : "latest";
  const detected = detectInstallMethod(undefined, channel);
  const failed = updateInfo.error !== undefined && updateInfo.error !== "offline";

  if (isJson) {
    stdout.write(`${JSON.stringify({ ...updateInfo, installMethod: detected }, null, 2)}\n`);
    return failed ? 1 : 0;
  }

  if (failed) {
    stderr.write(`Could not check for updates: ${updateInfo.error}\n`);
    return 1;
  }

  if (isCheckOnly) {
    stdout.write(`Current version: ${updateInfo.currentVersion}\n`);
    stdout.write(`Latest version:  ${updateInfo.latestVersion}\n`);
    stdout.write(`Changelog:       ${updateInfo.changelogUrl}\n`);
    if (updateInfo.error === "offline") {
      stdout.write("Status:          Check skipped (RYLOW_OFFLINE is set).\n");
    } else if (updateInfo.updateAvailable) {
      stdout.write(
        "Status:          Update available! Run 'rylow update' to view install command.\n",
      );
    } else {
      stdout.write("Status:          Rylow is up to date.\n");
    }
    return 0;
  }

  if (updateInfo.error === "offline") {
    stdout.write("Offline (RYLOW_OFFLINE is set): the update check was skipped.\n");
    return 0;
  }
  if (!updateInfo.updateAvailable) {
    stdout.write(`Rylow is up to date (version ${updateInfo.currentVersion}).\n`);
    return 0;
  }

  stdout.write(
    `A new version of Rylow is available: ${updateInfo.currentVersion} -> ${updateInfo.latestVersion}\n\n`,
  );
  stdout.write(`Detected installation method: ${detected.method}\n`);
  stdout.write(`To update, run:\n\n  ${detected.command}\n\n`);
  stdout.write(`Changelog: ${updateInfo.changelogUrl}\n`);
  return 0;
}
