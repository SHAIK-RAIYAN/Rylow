import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { SkillSource, SkillTrust } from "./types.js";

export interface SkillLockEntry {
  source: string;
  resolved?: string | undefined;
  contentHash: string;
  installedAt: string;
  trust: SkillTrust;
  subdir?: string | undefined;
}

export interface SkillsLockfile {
  version: 1;
  skills: Record<string, SkillLockEntry>;
}

export interface LockfileLocationOptions {
  scope: "user" | "project";
  workspaceRoot?: string | undefined;
  userHome?: string | undefined;
}

/**
 * Returns the normative lockfile path for the given scope.
 * User: ~/.rylow/skills/skills-lock.json
 * Project: <workspaceRoot>/.rylow/skills-lock.json
 * Normative reference: SKILLS.md §6
 */
export function getLockfilePath(options: LockfileLocationOptions): string {
  if (options.scope === "project") {
    const root = options.workspaceRoot ?? process.cwd();
    return path.join(root, ".rylow", "skills-lock.json");
  }
  const home = options.userHome ?? os.homedir();
  return path.join(home, ".rylow", "skills", "skills-lock.json");
}

/**
 * Returns the destination skills directory for the given scope.
 * User: ~/.rylow/skills
 * Project: <workspaceRoot>/.rylow/skills
 */
export function getSkillsDirectory(options: LockfileLocationOptions): string {
  if (options.scope === "project") {
    const root = options.workspaceRoot ?? process.cwd();
    return path.join(root, ".rylow", "skills");
  }
  const home = options.userHome ?? os.homedir();
  return path.join(home, ".rylow", "skills");
}

/**
 * Reads a skills-lock.json file. Returns empty lockfile if missing or unparseable.
 */
export async function readSkillsLockfile(lockfilePath: string): Promise<SkillsLockfile> {
  try {
    const data = await fs.readFile(lockfilePath, "utf8");
    const parsed = JSON.parse(data);
    if (parsed && typeof parsed === "object" && typeof parsed.skills === "object") {
      return {
        version: 1,
        skills: parsed.skills ?? {},
      };
    }
  } catch {
    // Return empty lockfile on missing or invalid file
  }
  return { version: 1, skills: {} };
}

/**
 * Writes formatted JSON content to a skills-lock.json file atomically.
 */
export async function writeSkillsLockfile(
  lockfilePath: string,
  lockfile: SkillsLockfile,
): Promise<void> {
  await fs.mkdir(path.dirname(lockfilePath), { recursive: true });
  await fs.writeFile(lockfilePath, `${JSON.stringify(lockfile, null, 2)}\n`, "utf8");
}

/**
 * Updates or adds an entry in the lockfile.
 */
export async function updateLockfileEntry(
  lockfilePath: string,
  name: string,
  entry: SkillLockEntry,
): Promise<void> {
  const lockfile = await readSkillsLockfile(lockfilePath);
  lockfile.skills[name] = entry;
  await writeSkillsLockfile(lockfilePath, lockfile);
}

/**
 * Removes an entry from the lockfile.
 */
export async function removeLockfileEntry(lockfilePath: string, name: string): Promise<boolean> {
  const lockfile = await readSkillsLockfile(lockfilePath);
  if (lockfile.skills[name]) {
    delete lockfile.skills[name];
    await writeSkillsLockfile(lockfilePath, lockfile);
    return true;
  }
  return false;
}

/**
 * Updates trust status for a skill in the lockfile.
 */
export async function setLockfileTrust(
  lockfilePath: string,
  name: string,
  trust: SkillTrust,
): Promise<boolean> {
  const lockfile = await readSkillsLockfile(lockfilePath);
  if (lockfile.skills[name]) {
    lockfile.skills[name].trust = trust;
    await writeSkillsLockfile(lockfilePath, lockfile);
    return true;
  }
  return false;
}

/**
 * Records a trust decision for a discovered skill in the lockfile of the scope
 * it lives in, bound to its current content hash (a changed skill is untrusted
 * again). Skills read from .agents/skills or built in have no lockfile scope,
 * so the decision cannot be kept and the reason says so.
 */
export async function persistSkillTrust(
  skill: { name: string; source: SkillSource; contentHash: string },
  trust: "trusted" | "blocked",
  options: { workspaceRoot: string; userHome?: string | undefined },
): Promise<{ ok: true; lockfilePath: string } | { ok: false; reason: string }> {
  const scope = skill.source === "project" ? "project" : skill.source === "user" ? "user" : null;
  if (!scope) {
    return {
      ok: false,
      reason:
        skill.source === "builtin"
          ? `'${skill.name}' is built in and always trusted.`
          : `'${skill.name}' is read from ${skill.source}, which has no trust lockfile. Copy it into .rylow/skills (project) or ~/.rylow/skills (user) to manage its trust.`,
    };
  }
  const lockfilePath = getLockfilePath({
    scope,
    workspaceRoot: options.workspaceRoot,
    userHome: options.userHome,
  });
  const existing = (await readSkillsLockfile(lockfilePath)).skills[skill.name];
  await updateLockfileEntry(lockfilePath, skill.name, {
    source: existing?.source ?? "local",
    resolved: existing?.resolved,
    subdir: existing?.subdir,
    installedAt: existing?.installedAt ?? new Date().toISOString(),
    contentHash: skill.contentHash,
    trust,
  });
  return { ok: true, lockfilePath };
}
