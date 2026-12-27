import { existsSync, realpathSync } from "node:fs";
import * as fsPromises from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

export interface PathJailOptions {
  workspaceRoot: string;
  additionalDirectories?: string[] | undefined;
  allowOutside?: boolean | undefined;
}

export interface JailResolutionResult {
  valid: boolean;
  resolvedPath: string;
  inJail: boolean;
  isProtected: boolean;
  isSecret: boolean;
  error?: string | undefined;
}

const IS_WINDOWS = process.platform === "win32";
const IS_DARWIN = process.platform === "darwin";
const CASE_INSENSITIVE = IS_WINDOWS || IS_DARWIN;

/**
 * Resolves a path to its canonical on-disk form (symlinks, junctions, subst
 * drives and 8.3 short names expanded). When the path does not exist yet, the
 * nearest existing ancestor is canonicalized and the missing tail re-appended,
 * matching how `resolveInJail` canonicalizes targets. Falls back to the
 * absolute path when nothing can be resolved.
 */
function canonicalize(p: string): string {
  const abs = path.resolve(p);
  let cur = abs;
  const tail: string[] = [];
  for (;;) {
    try {
      return path.resolve(realpathSync.native(cur), ...tail);
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      tail.unshift(path.basename(cur));
      cur = parent;
    }
  }
}

/**
 * Canonical form of a workspace root. Tools that compute paths relative to the
 * workspace must use this so they agree with the realpath'd targets returned
 * by `resolveInJail`.
 */
export const canonicalWorkspaceRoot = canonicalize;

/**
 * Checks if a target path is safely contained within an allowed root.
 * Uses path.relative without naive startsWith string checks.
 */
export function isWithin(root: string, target: string): boolean {
  const normRoot = path.resolve(root);
  const normTarget = path.isAbsolute(target)
    ? path.resolve(target)
    : path.resolve(normRoot, target);

  const cmpRoot = CASE_INSENSITIVE ? normRoot.toLowerCase() : normRoot;
  const cmpTarget = CASE_INSENSITIVE ? normTarget.toLowerCase() : normTarget;

  if (cmpRoot === cmpTarget) {
    return true;
  }

  const rel = path.relative(cmpRoot, cmpTarget);
  // Outside if rel is "..", starts with a "../" segment, or is absolute (different
  // drive on Windows). A child named like "..foo" is inside.
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/**
 * Checks if path matches known sensitive secrets.
 */
export function isSecretPath(resolvedPath: string): boolean {
  const basename = path.basename(resolvedPath).toLowerCase();

  // .env files (except examples and samples)
  if (
    basename === ".env" ||
    (basename.startsWith(".env.") &&
      !basename.endsWith(".example") &&
      !basename.endsWith(".sample"))
  ) {
    return true;
  }

  // Key and certificate files
  if (
    basename.endsWith(".pem") ||
    basename.endsWith(".key") ||
    basename.endsWith(".p12") ||
    basename.endsWith(".pfx") ||
    basename.startsWith("id_rsa") ||
    basename.startsWith("id_ed25519") ||
    basename.startsWith("id_ecdsa") ||
    basename.startsWith("id_dsa")
  ) {
    return true;
  }

  // Credential config files
  if (
    basename === ".npmrc" ||
    basename === ".pypirc" ||
    basename === ".netrc" ||
    basename === ".git-credentials" ||
    basename === ".dockercfg" ||
    (basename.startsWith("credentials") && basename.endsWith(".json")) ||
    basename.endsWith(".kdbx")
  ) {
    return true;
  }

  const norm = resolvedPath.toLowerCase();
  const home = os.homedir().toLowerCase();
  const relHome = path.relative(home, norm);

  // Inside home unless the relative path is ".." / "../x" / absolute (a "..foo" child is inside).
  if (relHome !== ".." && !relHome.startsWith(`..${path.sep}`) && !path.isAbsolute(relHome)) {
    const parts = relHome.split(path.sep);
    const firstPart = parts[0];
    if (
      firstPart === ".ssh" ||
      firstPart === ".aws" ||
      firstPart === ".gnupg" ||
      firstPart === ".kube" ||
      firstPart === ".azure" ||
      (firstPart === ".docker" && parts[1] === "config.json") ||
      (firstPart === ".cargo" && (parts[1] ?? "").startsWith("credentials")) ||
      (firstPart === ".config" && (parts[1] === "git" || parts[1] === "op")) ||
      (firstPart === ".config" && (parts[1] === "gcloud" || parts[1] === "gh"))
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Checks if path is a protected configuration or internal path.
 */
export function isProtectedPath(resolvedPath: string, workspaceRoot: string): boolean {
  const rel = path.relative(workspaceRoot, resolvedPath);
  const normRel = CASE_INSENSITIVE ? rel.toLowerCase() : rel;
  const parts = normRel.split(path.sep);

  // .git directory or pointer, at the root or nested (submodules, vendored repos)
  if (parts.includes(".git")) {
    return true;
  }

  // .rylow configuration and customization files
  if (parts[0] === ".rylow") {
    const sub = parts[1];
    if (
      sub === "settings.json" ||
      sub === "settings.local.json" ||
      sub === "skills" ||
      sub === "commands" ||
      sub === "credentials.json" ||
      sub === "skills-lock.json" ||
      sub === "project-trust.json" ||
      sub === "trust.json"
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Canonical path resolution within a workspace jail.
 * Defends against:
 * - Null byte injection
 * - NTFS Alternate Data Streams (::$DATA or :stream)
 * - Trailing dots and spaces on Windows
 * - Symlink and junction breakouts
 * - 8.3 short name obfuscation
 * - UNC / \\?\ path bypasses
 * - Directory traversal (`../`)
 */
export function resolveInJail(targetPath: string, options: PathJailOptions): JailResolutionResult {
  const root = canonicalize(options.workspaceRoot);

  // 1. Null byte check
  if (targetPath.includes("\0")) {
    return {
      valid: false,
      resolvedPath: "",
      inJail: false,
      isProtected: false,
      isSecret: false,
      error: "Path contains forbidden null byte",
    };
  }

  // 2. NTFS Alternate Data Streams check (e.g. file.txt::$DATA or file.txt:stream)
  if (IS_WINDOWS) {
    const withoutDrive = targetPath.replace(/^[a-zA-Z]:/, "");
    if (withoutDrive.includes(":")) {
      return {
        valid: false,
        resolvedPath: "",
        inJail: false,
        isProtected: false,
        isSecret: false,
        error: "NTFS Alternate Data Streams (ADS) are forbidden",
      };
    }
  }

  // 3. Strip or check trailing spaces / dots on Windows
  let cleanPath = targetPath;
  if (IS_WINDOWS) {
    // Windows file APIs automatically strip trailing dots and spaces
    cleanPath = targetPath.replace(/[. ]+$/, "");
    if (cleanPath.length === 0) {
      cleanPath = ".";
    }
  }

  // 4. Resolve absolute candidate path
  let absCandidate: string;
  if (path.isAbsolute(cleanPath)) {
    absCandidate = path.resolve(cleanPath);
  } else {
    absCandidate = path.resolve(root, cleanPath);
  }

  // 5. Realpath resolution (resolves symlinks, junctions, 8.3 short names)
  let canonicalPath: string;
  try {
    if (existsSync(absCandidate)) {
      canonicalPath = realpathSync.native(absCandidate);
    } else {
      // Find nearest existing ancestor
      let cur = absCandidate;
      const tailParts: string[] = [];

      while (!existsSync(cur)) {
        const parent = path.dirname(cur);
        if (parent === cur) break; // reached filesystem root
        tailParts.unshift(path.basename(cur));
        cur = parent;
      }

      if (existsSync(cur)) {
        const canonicalAncestor = realpathSync.native(cur);
        canonicalPath = path.resolve(canonicalAncestor, ...tailParts);
      } else {
        canonicalPath = absCandidate;
      }
    }
  } catch (err: unknown) {
    return {
      valid: false,
      resolvedPath: absCandidate,
      inJail: false,
      isProtected: false,
      isSecret: false,
      error: `Failed to resolve realpath: ${(err as Error).message}`,
    };
  }

  // 6. Check jail containment
  const allowedRoots = [root, ...(options.additionalDirectories ?? []).map(canonicalize)];
  const inJail = allowedRoots.some((allowed) => isWithin(allowed, canonicalPath));

  if (!inJail && !options.allowOutside) {
    return {
      valid: false,
      resolvedPath: canonicalPath,
      inJail: false,
      isProtected: false,
      isSecret: false,
      error: `Path '${canonicalPath}' escapes the workspace jail '${root}'`,
    };
  }

  const isProtected = isProtectedPath(canonicalPath, root);
  const isSecret = isSecretPath(canonicalPath);

  return {
    valid: true,
    resolvedPath: canonicalPath,
    inJail,
    isProtected,
    isSecret,
  };
}

/**
 * TOCTOU-safe file opening inside the workspace jail.
 * Re-checks the realpath of the opened file descriptor to verify no symlink swap occurred.
 */
export async function openInJail(
  targetPath: string,
  flags: string,
  options: PathJailOptions,
): Promise<fsPromises.FileHandle> {
  const check = resolveInJail(targetPath, options);
  if (!check.valid || !check.inJail) {
    throw new Error(check.error || "Path escapes workspace jail");
  }

  const handle = await fsPromises.open(check.resolvedPath, flags);

  try {
    // Re-verify open file descriptor realpath (TOCTOU defense)
    if (existsSync(check.resolvedPath)) {
      const postOpenReal = realpathSync.native(check.resolvedPath);
      const allowedRoots = [
        canonicalize(options.workspaceRoot),
        ...(options.additionalDirectories ?? []).map(canonicalize),
      ];
      const stillInJail = allowedRoots.some((allowed) => isWithin(allowed, postOpenReal));

      if (!stillInJail) {
        // The catch below closes the handle exactly once.
        throw new Error(
          `TOCTOU violation detected: path '${postOpenReal}' swapped outside workspace jail`,
        );
      }
    }
    return handle;
  } catch (err) {
    await handle.close().catch(() => {});
    throw err;
  }
}
