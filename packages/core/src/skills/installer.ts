import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import { isWithin } from "@rylow/sandbox";
import {
  getLockfilePath,
  getSkillsDirectory,
  readSkillsLockfile,
  removeLockfileEntry,
  setLockfileTrust,
  updateLockfileEntry,
  writeProjectSkillTrust,
} from "./lockfile.js";
import type { SkillMeta, SkillTrust } from "./types.js";
import { computeSkillHash, isValidSkillName, validateSkill } from "./validator.js";

const execFileAsync = promisify(execFile);
const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";

export type SkillSourceKind = "local" | "git" | "npm" | "index";

export interface ParsedSkillSource {
  kind: SkillSourceKind;
  raw: string;
  urlOrPath: string;
  ref?: string | undefined;
  subdir?: string | undefined;
  packageName?: string | undefined;
  version?: string | undefined;
}

/**
 * Parses skill source specifiers per SKILLS.md §6.
 * Formats:
 * - ./local/path or /abs/path
 * - git+https://host/org/repo[#ref][:subdir]
 * - npm:<package>[@version][:subdir]
 * - index:<name>
 */
export function parseSkillSource(source: string): ParsedSkillSource {
  const trimmed = source.trim();

  // 1. Index specifier
  if (trimmed.startsWith("index:")) {
    return {
      kind: "index",
      raw: trimmed,
      urlOrPath: trimmed.slice(6).trim(),
    };
  }

  // 2. npm specifier
  if (trimmed.startsWith("npm:")) {
    const spec = trimmed.slice(4).trim();
    let pkgPart = spec;
    let subdir: string | undefined;
    const colonIdx = spec.indexOf(":");
    if (colonIdx !== -1) {
      pkgPart = spec.slice(0, colonIdx);
      subdir = spec.slice(colonIdx + 1);
    }

    let packageName = pkgPart;
    let version: string | undefined;
    const atIdx = pkgPart.lastIndexOf("@");
    if (atIdx > 0) {
      packageName = pkgPart.slice(0, atIdx);
      version = pkgPart.slice(atIdx + 1);
    }

    return {
      kind: "npm",
      raw: trimmed,
      urlOrPath: pkgPart,
      packageName,
      version,
      subdir,
    };
  }

  // 3. Git specifier
  if (
    trimmed.startsWith("git+") ||
    trimmed.startsWith("git://") ||
    trimmed.startsWith("git@") ||
    (trimmed.startsWith("https://") &&
      (trimmed.includes("github.com") ||
        trimmed.includes("gitlab.com") ||
        trimmed.endsWith(".git")))
  ) {
    let clean = trimmed.startsWith("git+") ? trimmed.slice(4) : trimmed;
    let subdir: string | undefined;
    let ref: string | undefined;

    const colonIdx = clean.lastIndexOf(":");
    if (colonIdx > 8) {
      subdir = clean.slice(colonIdx + 1);
      clean = clean.slice(0, colonIdx);
    }

    const hashIdx = clean.indexOf("#");
    if (hashIdx !== -1) {
      ref = clean.slice(hashIdx + 1);
      clean = clean.slice(0, hashIdx);
    }

    return {
      kind: "git",
      raw: trimmed,
      urlOrPath: clean,
      ref,
      subdir,
    };
  }

  // 4. Local path specifier
  return {
    kind: "local",
    raw: trimmed,
    urlOrPath: trimmed,
  };
}

export interface InstallSkillOptions {
  source: string;
  name?: string | undefined;
  scope?: "user" | "project" | undefined;
  trust?: boolean | undefined;
  /** Fetch, validate and hash only: nothing is installed (used by update --check). */
  dryRun?: boolean | undefined;
  workspaceRoot?: string | undefined;
  userHome?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
}

export interface InstallSkillResult {
  name: string;
  source: string;
  targetDir: string;
  trust: SkillTrust;
  contentHash: string;
  resolved?: string | undefined;
  meta: SkillMeta;
}

/**
 * Installs a skill from local directory, git repository, or npm package.
 * Enforces:
 * 1. Strict validation per Agent Skills format.
 * 2. Safe extraction (npm pack + extract with zero lifecycle script execution).
 * 3. Default untrusted unless explicit --trust flag is passed.
 * 4. Pinned commit SHA (for git) and sha256 contentHash recorded in lockfile.
 */
export async function installSkill(options: InstallSkillOptions): Promise<InstallSkillResult> {
  const scope = options.scope ?? "user";
  const userHome = options.userHome ?? os.homedir();
  const workspaceRoot = options.workspaceRoot ?? process.cwd();
  const parsed = parseSkillSource(options.source);

  // If index: resolve from cache index
  if (parsed.kind === "index") {
    const indexPath = path.join(userHome, ".rylow", "cache", "skills-index.json");
    if (!existsSync(indexPath)) {
      throw new Error(
        `Skill index not found at ${indexPath}. Run 'rylow skills search' or update index.`,
      );
    }
    const indexData = JSON.parse(await fs.readFile(indexPath, "utf8"));
    const entry = (indexData.skills ?? []).find(
      (s: { name: string; source: string }) => s.name === parsed.urlOrPath,
    );
    if (!entry) {
      throw new Error(`Skill '${parsed.urlOrPath}' not found in skills index.`);
    }
    return installSkill({
      ...options,
      source: entry.source,
      name: options.name ?? entry.name,
    });
  }

  const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-skill-install-"));

  try {
    let skillSourceDir: string;
    let resolved: string | undefined;

    if (parsed.kind === "local") {
      const resolvedPath = path.isAbsolute(parsed.urlOrPath)
        ? parsed.urlOrPath
        : path.resolve(workspaceRoot, parsed.urlOrPath);

      if (!existsSync(resolvedPath)) {
        throw new Error(`Local skill path does not exist: ${resolvedPath}`);
      }

      skillSourceDir = resolvedPath;
    } else if (parsed.kind === "git") {
      const cloneDir = path.join(tmpBase, "clone");
      await fs.mkdir(cloneDir, { recursive: true });

      const cloneArgs = ["clone", "--depth", "1"];
      if (parsed.ref) {
        cloneArgs.push("--branch", parsed.ref);
      }
      cloneArgs.push(parsed.urlOrPath, cloneDir);

      try {
        await execFileAsync("git", cloneArgs, { env: options.env });
      } catch (err) {
        // If shallow clone with branch failed (e.g. ref is a commit SHA), try full clone then checkout
        if (parsed.ref) {
          await fs.rm(cloneDir, { recursive: true, force: true });
          await execFileAsync("git", ["clone", parsed.urlOrPath, cloneDir], {
            env: options.env,
          });
          await execFileAsync("git", ["checkout", parsed.ref], {
            cwd: cloneDir,
            env: options.env,
          });
        } else {
          throw new Error(
            `Failed to clone git repository ${parsed.urlOrPath}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      const { stdout: revStdout } = await execFileAsync("git", ["rev-parse", "HEAD"], {
        cwd: cloneDir,
        env: options.env,
      });
      resolved = revStdout.trim();

      skillSourceDir = parsed.subdir ? path.join(cloneDir, parsed.subdir) : cloneDir;
    } else if (parsed.kind === "npm") {
      const packDir = path.join(tmpBase, "pack");
      const extractDir = path.join(tmpBase, "extract");
      await fs.mkdir(packDir, { recursive: true });
      await fs.mkdir(extractDir, { recursive: true });

      const pkgSpec = parsed.version
        ? `${parsed.packageName}@${parsed.version}`
        : (parsed.packageName ?? parsed.urlOrPath);

      // npm pack --ignore-scripts: NEVER runs lifecycle scripts (preinstall, postinstall, etc.)
      const isWin = process.platform === "win32";
      await execFileAsync(
        npmCmd,
        ["pack", pkgSpec, "--ignore-scripts", "--pack-destination", packDir],
        { env: options.env, shell: isWin },
      );

      const files = await fs.readdir(packDir);
      const tgz = files.find((f) => f.endsWith(".tgz"));
      if (!tgz) {
        throw new Error(`npm pack did not produce a .tgz archive for ${pkgSpec}`);
      }

      // Extract archive safely with tar
      const tgzPath = path.join(packDir, tgz);
      await execFileAsync("tar", ["-xzf", tgzPath, "-C", extractDir]);

      // Read package.json to get resolved version if available
      try {
        const pkgJson = JSON.parse(
          await fs.readFile(path.join(extractDir, "package", "package.json"), "utf8"),
        );
        resolved = pkgJson.version ?? parsed.version;
      } catch {
        resolved = parsed.version;
      }

      skillSourceDir = parsed.subdir
        ? path.join(extractDir, "package", parsed.subdir)
        : path.join(extractDir, "package");
    } else {
      throw new Error(`Unsupported skill source kind`);
    }

    // Inspect SKILL.md to determine skill name
    const skillMdPath = path.join(skillSourceDir, "SKILL.md");
    if (!existsSync(skillMdPath)) {
      throw new Error(`Invalid skill source: missing required 'SKILL.md' in ${skillSourceDir}`);
    }

    // Read YAML frontmatter to extract declared name
    const content = await fs.readFile(skillMdPath, "utf8");
    const frontmatterMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (!frontmatterMatch?.[1]) {
      throw new Error(`Invalid skill: missing YAML frontmatter in SKILL.md`);
    }

    const { parse } = await import("yaml");
    const parsedFrontmatter = parse(frontmatterMatch[1]);
    const declaredName: string = options.name ?? parsedFrontmatter?.name;
    if (!declaredName || typeof declaredName !== "string") {
      throw new Error(`Invalid skill: missing 'name' in frontmatter`);
    }

    // The name comes from untrusted frontmatter (or --name): validate it before any path use.
    if (!isValidSkillName(declaredName)) {
      throw new Error(`Invalid skill name '${declaredName}'`);
    }

    // Stage in directory matching declared name for strict validation
    const stagedDir = path.join(tmpBase, "staged", declaredName);
    if (!isWithin(path.join(tmpBase, "staged"), stagedDir)) {
      throw new Error(`Invalid skill name '${declaredName}'`);
    }
    await fs.mkdir(path.dirname(stagedDir), { recursive: true });
    await fs.cp(skillSourceDir, stagedDir, { recursive: true });

    // Validate staged skill
    const val = await validateSkill({
      dir: stagedDir,
      source: scope === "user" ? "user" : "project",
      parentDirName: declaredName,
    });

    if (!val.valid || !val.skill) {
      throw new Error(`Skill validation failed for '${declaredName}': ${val.errors.join("; ")}`);
    }

    const meta = val.skill;
    const contentHash = await computeSkillHash(stagedDir);

    if (options.dryRun) {
      // Fetch and hash only: nothing is copied and the lockfile is untouched (update --check).
      const dryTarget = path.join(
        getSkillsDirectory({ scope, workspaceRoot, userHome }),
        declaredName,
      );
      return {
        name: declaredName,
        source: options.source,
        targetDir: dryTarget,
        trust: "untrusted" as SkillTrust,
        contentHash,
        resolved,
        meta,
      };
    }

    // Target installation directory: ~/.rylow/skills/<name> or <workspaceRoot>/.rylow/skills/<name>
    const destSkillsDir = getSkillsDirectory({ scope, workspaceRoot, userHome });
    const targetDir = path.join(destSkillsDir, declaredName);

    await fs.mkdir(destSkillsDir, { recursive: true });
    if (existsSync(targetDir)) {
      await fs.rm(targetDir, { recursive: true, force: true });
    }
    await fs.cp(stagedDir, targetDir, { recursive: true });

    // Default trust: UNTRUSTED unless explicit options.trust is true
    const trust: SkillTrust = options.trust ? "trusted" : "untrusted";

    // Update lockfile
    const lockfilePath = getLockfilePath({ scope, workspaceRoot, userHome });
    await updateLockfileEntry(lockfilePath, declaredName, {
      source: options.source,
      resolved,
      contentHash,
      installedAt: new Date().toISOString(),
      trust,
      subdir: parsed.subdir,
    });

    if (scope === "project" && trust === "trusted") {
      await writeProjectSkillTrust(workspaceRoot, declaredName, { contentHash, trust }, userHome);
    }

    meta.trust = trust;
    meta.dir = targetDir;
    meta.contentHash = contentHash;

    return {
      name: declaredName,
      source: options.source,
      targetDir,
      trust,
      contentHash,
      resolved,
      meta,
    };
  } finally {
    await fs.rm(tmpBase, { recursive: true, force: true }).catch(() => {});
  }
}

export interface RemoveSkillOptions {
  name: string;
  scope?: "user" | "project" | undefined;
  workspaceRoot?: string | undefined;
  userHome?: string | undefined;
}

/**
 * Removes an installed skill and deletes its lockfile entry.
 */
export async function removeSkill(
  options: RemoveSkillOptions,
): Promise<{ name: string; removed: boolean }> {
  const scope = options.scope ?? "user";
  const userHome = options.userHome ?? os.homedir();
  const workspaceRoot = options.workspaceRoot ?? process.cwd();

  if (!isValidSkillName(options.name)) {
    throw new Error(`Invalid skill name '${options.name}'`);
  }
  const skillsDir = getSkillsDirectory({ scope, workspaceRoot, userHome });
  const lockfilePath = getLockfilePath({ scope, workspaceRoot, userHome });
  const targetDir = path.join(skillsDir, options.name);

  let removedFromDisk = false;
  if (existsSync(targetDir)) {
    await fs.rm(targetDir, { recursive: true, force: true });
    removedFromDisk = true;
  }

  const removedFromLockfile = await removeLockfileEntry(lockfilePath, options.name);

  return {
    name: options.name,
    removed: removedFromDisk || removedFromLockfile,
  };
}

export interface UpdateSkillOptions {
  name?: string | undefined;
  all?: boolean | undefined;
  check?: boolean | undefined;
  scope?: "user" | "project" | undefined;
  trust?: boolean | undefined;
  workspaceRoot?: string | undefined;
  userHome?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
}

export interface UpdateSkillResult {
  name: string;
  updated: boolean;
  previousHash: string;
  newHash?: string | undefined;
  trust: SkillTrust;
  hasChanges?: boolean | undefined;
  error?: string | undefined;
}

/**
 * Updates one or all installed skills.
 * Re-computes contentHash: if changed, resets trust to 'untrusted' unless options.trust is true.
 */
export async function updateSkills(options: UpdateSkillOptions): Promise<UpdateSkillResult[]> {
  const scope = options.scope ?? "user";
  const userHome = options.userHome ?? os.homedir();
  const workspaceRoot = options.workspaceRoot ?? process.cwd();
  const lockfilePath = getLockfilePath({ scope, workspaceRoot, userHome });
  const lockfile = await readSkillsLockfile(lockfilePath);

  const targetNames = options.all
    ? Object.keys(lockfile.skills)
    : options.name
      ? [options.name]
      : [];

  if (targetNames.length === 0) {
    return [];
  }

  const results: UpdateSkillResult[] = [];

  for (const name of targetNames) {
    const entry = lockfile.skills[name];
    if (!entry) {
      results.push({
        name,
        updated: false,
        previousHash: "",
        trust: "untrusted",
        error: `Skill '${name}' not found in lockfile.`,
      });
      continue;
    }

    if (entry.source === "local") {
      // Written by a trust decision, not by an install: there is no source to update from.
      results.push({
        name,
        updated: false,
        previousHash: entry.contentHash,
        trust: entry.trust,
        error: `'${name}' was not installed from a source, so it cannot be updated.`,
      });
      continue;
    }

    try {
      const installRes = await installSkill({
        source: entry.source,
        name,
        dryRun: options.check === true,
        scope,
        trust: options.trust ?? false, // Default reset to untrusted on change per SKILLS.md §5
        workspaceRoot,
        userHome,
        env: options.env,
      });

      const hasChanges = installRes.contentHash !== entry.contentHash;
      if (options.check) {
        results.push({
          name,
          updated: false,
          previousHash: entry.contentHash,
          newHash: installRes.contentHash,
          trust: entry.trust,
          hasChanges,
        });
        continue;
      }
      // Per SKILLS.md §5: A content hash change -> back to untrusted
      // A block is sticky: an update never lifts it, not even with --trust.
      const finalTrust: SkillTrust =
        entry.trust === "blocked"
          ? "blocked"
          : options.trust
            ? "trusted"
            : hasChanges
              ? "untrusted"
              : entry.trust;

      if (finalTrust !== installRes.trust) {
        await setLockfileTrust(lockfilePath, name, finalTrust);
      }

      results.push({
        name,
        updated: true,
        previousHash: entry.contentHash,
        newHash: installRes.contentHash,
        trust: finalTrust,
        hasChanges,
      });
    } catch (err) {
      results.push({
        name,
        updated: false,
        previousHash: entry.contentHash,
        trust: entry.trust,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return results;
}

/**
 * Sets skill trust to 'trusted' in lockfile.
 */
export async function trustSkill(options: {
  name: string;
  scope?: "user" | "project" | undefined;
  workspaceRoot?: string | undefined;
  userHome?: string | undefined;
}): Promise<boolean> {
  const scope = options.scope ?? "user";
  const userHome = options.userHome ?? os.homedir();
  const workspaceRoot = options.workspaceRoot ?? process.cwd();
  const lockfilePath = getLockfilePath({ scope, workspaceRoot, userHome });
  if (scope === "project") return setProjectTrust(options.name, workspaceRoot, userHome, "trusted");
  return setLockfileTrust(lockfilePath, options.name, "trusted");
}

/** Records a project skill's trust in the user's own store, bound to its current content hash. */
async function setProjectTrust(
  name: string,
  workspaceRoot: string,
  userHome: string,
  trust: SkillTrust,
): Promise<boolean> {
  const dir = path.join(getSkillsDirectory({ scope: "project", workspaceRoot, userHome }), name);
  if (!existsSync(dir)) return false;
  const contentHash = await computeSkillHash(dir);
  await writeProjectSkillTrust(workspaceRoot, name, { contentHash, trust }, userHome);
  return true;
}

/**
 * Sets skill trust to 'blocked' in lockfile.
 */
export async function blockSkill(options: {
  name: string;
  scope?: "user" | "project" | undefined;
  workspaceRoot?: string | undefined;
  userHome?: string | undefined;
}): Promise<boolean> {
  const scope = options.scope ?? "user";
  const userHome = options.userHome ?? os.homedir();
  const workspaceRoot = options.workspaceRoot ?? process.cwd();
  const lockfilePath = getLockfilePath({ scope, workspaceRoot, userHome });
  if (scope === "project") {
    await setLockfileTrust(lockfilePath, options.name, "blocked"); // blocking in the repo is safe
    return setProjectTrust(options.name, workspaceRoot, userHome, "blocked");
  }
  return setLockfileTrust(lockfilePath, options.name, "blocked");
}
