import type { ParsedArgs } from "../args.js";
import type { CliIO } from "../cli.js";
import { checkForUpdate, detectInstallMethod } from "../update/checker.js";

/**
 * Handles `rylow update [--check] [--force] [--json]` CLI command.
 * Normative reference: docs/blueprint/product/INSTALLATION_AND_RELEASE.md §5
 */
export async function runUpdateCommand(args: ParsedArgs, io: CliIO = {}): Promise<number> {
  const stdout = io.stdout ?? process.stdout;

  const isCheckOnly = Boolean(args.flags.check);
  const isForce = Boolean(args.flags.force);
  const isJson = Boolean(args.flags.json);

  const updateInfo = await checkForUpdate({ force: isForce });
  const detected = detectInstallMethod();

  if (isJson) {
    stdout.write(`${JSON.stringify({ ...updateInfo, installMethod: detected }, null, 2)}\n`);
    return 0;
  }

  if (isCheckOnly) {
    stdout.write(`Current version: ${updateInfo.currentVersion}\n`);
    stdout.write(`Latest version:  ${updateInfo.latestVersion}\n`);
    stdout.write(`Changelog:       ${updateInfo.changelogUrl}\n`);
    if (updateInfo.updateAvailable) {
      stdout.write(
        "Status:          Update available! Run 'rylow update' to view install command.\n",
      );
    } else {
      stdout.write("Status:          Rylow is up to date.\n");
    }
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
