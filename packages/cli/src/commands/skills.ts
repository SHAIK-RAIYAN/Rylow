import * as path from "node:path";
import {
  blockSkill,
  discoverSkills,
  installSkill,
  removeSkill,
  trustSkill,
  updateSkills,
  validateSkill,
} from "@rylow/core";
import type { ParsedArgs } from "../args.js";
import type { CliIO } from "../cli.js";

/**
 * Handles 'rylow skills [subcommand]' CLI executions.
 * Normative reference: SKILLS.md §6
 */
export async function runSkillsCommand(parsed: ParsedArgs, io: CliIO = {}): Promise<number> {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const env = io.env ?? process.env;
  const cwd = io.cwd ? io.cwd() : process.cwd();
  const userHome = env.HOME ?? env.USERPROFILE ?? undefined;

  const subcommand = parsed.positionals[0] ?? "list";
  const scopeFlag = parsed.flags.scope as "user" | "project" | undefined;
  const isJson = Boolean(parsed.flags.json);

  try {
    // 1. rylow skills list
    if (subcommand === "list") {
      const { skills } = await discoverSkills({ workspaceRoot: cwd, userHome });
      const filtered = scopeFlag
        ? skills.filter((s) =>
            scopeFlag === "project" ? s.source.startsWith("project") : s.source.startsWith("user"),
          )
        : skills;

      if (isJson) {
        stdout.write(`${JSON.stringify(filtered, null, 2)}\n`);
        return 0;
      }

      if (filtered.length === 0) {
        stdout.write("No skills found.\n");
        return 0;
      }

      stdout.write("Discovered Agent Skills:\n");
      for (const s of filtered) {
        const trustBadge =
          s.trust === "trusted" ? "[trusted]" : s.trust === "blocked" ? "[blocked]" : "[untrusted]";
        stdout.write(
          `  ${s.name.padEnd(20)} [${s.source.padEnd(14)}] ${trustBadge.padEnd(12)} ${s.description.slice(0, 50)}\n`,
        );
      }
      return 0;
    }

    // 2. rylow skills install <source> [--name <name>] [--scope user|project] [--trust]
    if (subcommand === "install") {
      const source = parsed.positionals[1];
      if (!source) {
        stderr.write(
          "Error: Missing skill source.\nUsage: rylow skills install <source> [--name <name>] [--scope user|project] [--trust]\n",
        );
        return 1;
      }

      const nameFlag = typeof parsed.flags.name === "string" ? parsed.flags.name : undefined;
      const trustFlag = Boolean(parsed.flags.trust);

      const result = await installSkill({
        source,
        name: nameFlag,
        scope: scopeFlag ?? "user",
        trust: trustFlag,
        workspaceRoot: cwd,
        userHome,
        env,
      });

      if (isJson) {
        stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        return 0;
      }

      stdout.write(`Installed skill '${result.name}'.\n`);
      stdout.write(`  Source:       ${result.source}\n`);
      stdout.write(`  Target:       ${result.targetDir}\n`);
      stdout.write(`  Content Hash: ${result.contentHash}\n`);
      stdout.write(`  Trust:        ${result.trust}\n`);
      if (result.resolved) {
        stdout.write(`  Resolved:     ${result.resolved}\n`);
      }
      if (result.trust === "untrusted") {
        stdout.write(
          `\nNote: Skill is untrusted by default. Run 'rylow skills trust ${result.name}' to trust it.\n`,
        );
      }
      return 0;
    }

    // 3. rylow skills remove <name> [--scope user|project]
    if (subcommand === "remove") {
      const name = parsed.positionals[1];
      if (!name) {
        stderr.write(
          "Error: Missing skill name to remove.\nUsage: rylow skills remove <name> [--scope user|project]\n",
        );
        return 1;
      }

      const res = await removeSkill({
        name,
        scope: scopeFlag ?? "user",
        workspaceRoot: cwd,
        userHome,
      });

      if (isJson) {
        stdout.write(`${JSON.stringify(res, null, 2)}\n`);
        return 0;
      }

      if (res.removed) {
        stdout.write(`Removed skill '${name}'.\n`);
      } else {
        stdout.write(`Skill '${name}' was not found in installed skills.\n`);
      }
      return 0;
    }

    // 4. rylow skills update [<name>|--all] [--check] [--scope user|project] [--trust]
    if (subcommand === "update") {
      const name = parsed.positionals[1];
      const allFlag = Boolean(parsed.flags.all) || !name;
      const checkFlag = Boolean(parsed.flags.check);
      const trustFlag = Boolean(parsed.flags.trust);

      const results = await updateSkills({
        name: allFlag ? undefined : name,
        all: allFlag,
        check: checkFlag,
        scope: scopeFlag ?? "user",
        trust: trustFlag,
        workspaceRoot: cwd,
        userHome,
        env,
      });

      if (isJson) {
        stdout.write(`${JSON.stringify(results, null, 2)}\n`);
        return 0;
      }

      if (results.length === 0) {
        stdout.write("No skills to update.\n");
        return 0;
      }

      let failedUpdates = 0;
      for (const res of results) {
        if (res.error) {
          failedUpdates++;
          stderr.write(`Failed to update '${res.name}': ${res.error}\n`);
        } else if (res.hasChanges) {
          stdout.write(
            `Updated '${res.name}': content hash changed (${res.previousHash.slice(0, 12)} -> ${res.newHash?.slice(0, 12)}). Trust: ${res.trust}\n`,
          );
        } else {
          stdout.write(`Skill '${res.name}' is already up-to-date.\n`);
        }
      }
      return failedUpdates > 0 ? 1 : 0;
    }

    // 5. rylow skills trust <name> [--scope user|project]
    if (subcommand === "trust") {
      const name = parsed.positionals[1];
      if (!name) {
        stderr.write(
          "Error: Missing skill name to trust.\nUsage: rylow skills trust <name> [--scope user|project]\n",
        );
        return 1;
      }

      const ok = await trustSkill({
        name,
        scope: scopeFlag ?? "user",
        workspaceRoot: cwd,
        userHome,
      });

      if (isJson) {
        stdout.write(`${JSON.stringify({ name, trusted: ok }, null, 2)}\n`);
        return ok ? 0 : 1;
      }

      if (ok) {
        stdout.write(`Skill '${name}' is now trusted.\n`);
        return 0;
      }
      stderr.write(`Skill '${name}' not found in lockfile.\n`);
      return 1;
    }

    // 6. rylow skills block <name> [--scope user|project]
    if (subcommand === "block") {
      const name = parsed.positionals[1];
      if (!name) {
        stderr.write(
          "Error: Missing skill name to block.\nUsage: rylow skills block <name> [--scope user|project]\n",
        );
        return 1;
      }

      const ok = await blockSkill({
        name,
        scope: scopeFlag ?? "user",
        workspaceRoot: cwd,
        userHome,
      });

      if (isJson) {
        stdout.write(`${JSON.stringify({ name, blocked: ok }, null, 2)}\n`);
        return ok ? 0 : 1;
      }

      if (ok) {
        stdout.write(`Skill '${name}' is now blocked.\n`);
        return 0;
      }
      stderr.write(`Skill '${name}' not found in lockfile.\n`);
      return 1;
    }

    // 7. rylow skills validate [path]
    if (subcommand === "validate") {
      const targetPath = parsed.positionals[1] ? path.resolve(cwd, parsed.positionals[1]) : cwd;

      const parentDirName = path.basename(targetPath);
      const res = await validateSkill({
        dir: targetPath,
        source: "project",
        parentDirName,
      });

      if (isJson) {
        stdout.write(`${JSON.stringify(res, null, 2)}\n`);
        return res.valid ? 0 : 1;
      }

      if (res.valid) {
        stdout.write(`Skill at '${targetPath}' is valid.\n`);
        if (res.warnings.length > 0) {
          stdout.write("Warnings:\n");
          for (const w of res.warnings) {
            stdout.write(`  - ${w}\n`);
          }
        }
        return 0;
      }

      stderr.write(`Skill at '${targetPath}' is invalid.\nErrors:\n`);
      for (const err of res.errors) {
        stderr.write(`  - ${err}\n`);
      }
      return 1;
    }

    stderr.write(
      `Unknown skills subcommand: ${subcommand}\nUsage: rylow skills [list|install|remove|update|trust|block|validate]\n`,
    );
    return 1;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (isJson) {
      stdout.write(`${JSON.stringify({ ok: false, error: msg }, null, 2)}\n`);
    } else {
      stderr.write(`Error: ${msg}\n`);
    }
    return 1;
  }
}
