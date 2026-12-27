import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { getLockfilePath, readProjectSkillTrust, readSkillsLockfile } from "./lockfile.js";
import type { SkillDiscoveryOptions, SkillMeta, SkillSource, SkillTrust } from "./types.js";
import { validateSkill } from "./validator.js";

interface DiscoveryLocation {
  dir: string;
  source: SkillSource;
}

/**
 * Discovers skills across project, user, and built-in roots per normative precedence.
 * Normative reference: SKILLS.md §2 & §5, CANONICAL_SPEC §3
 */
export async function discoverSkills(options: SkillDiscoveryOptions): Promise<{
  skills: SkillMeta[];
  shadowed: Array<{ name: string; shadowedBy: SkillSource; source: SkillSource }>;
}> {
  const { workspaceRoot } = options;
  const userHome = options.userHome ?? os.homedir();

  const locations: DiscoveryLocation[] = [
    // 1. <root>/.rylow/skills (project)
    {
      dir: path.join(workspaceRoot, ".rylow", "skills"),
      source: "project",
    },
    // 2. <root>/.agents/skills (project cross-tool)
    {
      dir: path.join(workspaceRoot, ".agents", "skills"),
      source: "project-agents",
    },
    // 3. ~/.rylow/skills (user)
    {
      dir: path.join(userHome, ".rylow", "skills"),
      source: "user",
    },
    // 4. ~/.agents/skills (user cross-tool read-only)
    {
      dir: path.join(userHome, ".agents", "skills"),
      source: "user-agents",
    },
  ];

  // 5. Built-in skills if directory provided or found
  if (options.builtinSkillsDir && existsSync(options.builtinSkillsDir)) {
    locations.push({
      dir: options.builtinSkillsDir,
      source: "builtin",
    });
  }

  const resolvedSkills = new Map<string, SkillMeta>();
  const shadowed: Array<{ name: string; shadowedBy: SkillSource; source: SkillSource }> = [];
  const disabled = new Set(options.disabledSkills ?? []);
  const blocked = new Set(options.blockedSkills ?? []);
  const trustedHashes = options.trustedHashes ?? {};

  const projectLock = await readSkillsLockfile(
    getLockfilePath({ scope: "project", workspaceRoot, userHome }),
  );
  const projectTrust = await readProjectSkillTrust(workspaceRoot, options.userHome);
  const userLock = await readSkillsLockfile(
    getLockfilePath({ scope: "user", workspaceRoot, userHome }),
  );

  for (const loc of locations) {
    if (!existsSync(loc.dir)) continue;

    let subdirs: string[] = [];
    try {
      const entries = await fs.readdir(loc.dir, { withFileTypes: true });
      subdirs = entries.filter((e) => e.isDirectory()).map((e) => e.name);
    } catch {
      continue;
    }

    for (const subdir of subdirs) {
      if (disabled.has(subdir)) continue;

      const skillPath = path.join(loc.dir, subdir);
      const val = await validateSkill({
        dir: skillPath,
        source: loc.source,
        parentDirName: subdir,
      });

      if (!val.valid || !val.skill) {
        // Skip invalid skills
        continue;
      }

      const skill = val.skill;

      // Check collision / shadowing
      const existing = resolvedSkills.get(skill.name);
      if (existing) {
        shadowed.push({
          name: skill.name,
          shadowedBy: existing.source,
          source: loc.source,
        });
        continue;
      }

      // Determine trust status
      let trust: SkillTrust = "untrusted";
      const lockEntry =
        loc.source === "project"
          ? projectLock.skills[skill.name]
          : loc.source === "user"
            ? userLock.skills[skill.name]
            : undefined;

      const ownProjectTrust = loc.source === "project" ? projectTrust[skill.name] : undefined;
      if (
        blocked.has(skill.name) ||
        lockEntry?.trust === "blocked" ||
        (ownProjectTrust?.trust === "blocked" && ownProjectTrust.contentHash === skill.contentHash)
      ) {
        trust = "blocked";
      } else if (loc.source === "builtin") {
        trust = "trusted";
      } else if (loc.source === "project") {
        // The repo's own lockfile cannot trust its skills; only the user's store can.
        if (
          ownProjectTrust?.trust === "trusted" &&
          ownProjectTrust.contentHash === skill.contentHash
        ) {
          trust = "trusted";
        } else if (trustedHashes[skill.name] === skill.contentHash) {
          trust = "trusted";
        }
      } else if (
        lockEntry &&
        lockEntry.trust === "trusted" &&
        lockEntry.contentHash === skill.contentHash
      ) {
        trust = "trusted";
      } else if (trustedHashes[skill.name] === skill.contentHash) {
        trust = "trusted";
      }

      skill.trust = trust;
      resolvedSkills.set(skill.name, skill);
    }
  }

  const skills = Array.from(resolvedSkills.values()).sort((a, b) => a.name.localeCompare(b.name));

  return { skills, shadowed };
}
