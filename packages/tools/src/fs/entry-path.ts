import { lstatSync } from "node:fs";
import * as path from "node:path";
import { canonicalWorkspaceRoot, isProtectedPath, resolveInJail } from "@rylow/sandbox";

export type EntryResolution =
  | {
      ok: true;
      /** Absolute path of the entry itself: the link, not its target, for a symlink. */
      path: string;
      /** Workspace-relative POSIX path of `path`. */
      rel: string;
      isSymlink: boolean;
      isProtected: boolean;
    }
  | { ok: false; error: string; code: "PATH_OUTSIDE_WORKSPACE" };

const CASE_INSENSITIVE = process.platform === "win32" || process.platform === "darwin";

/**
 * Resolves a path for move/delete. Unlike resolveInJail (which follows symlinks), this names
 * the directory entry itself: the parent directory is resolved and jailed, the leaf keeps the
 * caller's spelling. A symlink is therefore moved or deleted as a link, and a case-only
 * rename keeps the requested casing.
 *
 * `.rylow` itself counts as protected (a directory move onto it would merge over settings).
 */
export function resolveEntry(input: string, workspaceRoot: string): EntryResolution {
  const check = resolveInJail(input, { workspaceRoot });
  if (!check.valid || !check.inJail) {
    return {
      ok: false,
      error: check.error || `PATH_OUTSIDE_WORKSPACE: '${input}'`,
      code: "PATH_OUTSIDE_WORKSPACE",
    };
  }
  const root = canonicalWorkspaceRoot(workspaceRoot);
  const lexical = path.isAbsolute(input) ? path.resolve(input) : path.resolve(root, input);

  let entry = check.resolvedPath;
  let isSymlink = false;
  if (path.relative(root, check.resolvedPath) !== "") {
    const parent = resolveInJail(path.dirname(lexical), { workspaceRoot });
    if (!parent.valid || !parent.inJail) {
      return {
        ok: false,
        error: parent.error || `PATH_OUTSIDE_WORKSPACE: '${input}'`,
        code: "PATH_OUTSIDE_WORKSPACE",
      };
    }
    entry = path.join(parent.resolvedPath, path.basename(lexical));
    try {
      isSymlink = lstatSync(entry).isSymbolicLink();
    } catch {
      // does not exist yet
    }
  }

  const rel = path.relative(root, entry).replace(/\\/g, "/");
  const relCmp = CASE_INSENSITIVE ? rel.toLowerCase() : rel;
  const isProtected =
    (!isSymlink && check.isProtected) ||
    isProtectedPath(entry, root) ||
    relCmp === ".rylow" ||
    relCmp === ".git";
  return { ok: true, path: entry, rel, isSymlink, isProtected };
}
