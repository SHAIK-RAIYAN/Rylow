import * as fs from "node:fs/promises";
import * as path from "node:path";
import { canonicalWorkspaceRoot } from "./path-jail.js";

/** Trashed entries older than this are pruned on startup. */
export const TRASH_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * `.rylow/.gitignore` written when Rylow first creates local state in a workspace. Only
 * machine-local state is ignored: shared project files (settings.json, memory/, skills/)
 * must stay committable, so a blanket `*` would be wrong here.
 */
const RYLOW_GITIGNORE = [
  "# Rylow local state (written by Rylow). Shared project files stay tracked.",
  "trash/",
  "settings.local.json",
  "",
].join("\n");

/** Workspace trash directory used by delete_path, apply_patch and checkpoint restore. */
export function trashDir(workspaceRoot: string): string {
  return path.join(canonicalWorkspaceRoot(workspaceRoot), ".rylow", "trash");
}

/** Writes `.rylow/.gitignore` unless one exists, so `git add -A` never commits the trash. */
export async function ensureRylowGitignore(workspaceRoot: string): Promise<void> {
  const dir = path.join(canonicalWorkspaceRoot(workspaceRoot), ".rylow");
  await fs.mkdir(dir, { recursive: true });
  try {
    await fs.writeFile(path.join(dir, ".gitignore"), RYLOW_GITIGNORE, { flag: "wx" });
  } catch (err) {
    if ((err as { code?: string }).code !== "EEXIST") throw err;
  }
}

/**
 * Moves a file or directory into `<workspace>/.rylow/trash/` so deletions are recoverable.
 * Returns the absolute trash destination.
 */
export async function moveToTrash(workspaceRoot: string, absPath: string): Promise<string> {
  await ensureRylowGitignore(workspaceRoot);
  const dir = trashDir(workspaceRoot);
  await fs.mkdir(dir, { recursive: true });
  const suffix = Math.random().toString(36).slice(2, 6);
  const dest = path.join(dir, `${Date.now()}_${suffix}_${path.basename(absPath)}`);
  try {
    await fs.rename(absPath, dest);
  } catch {
    await fs.cp(absPath, dest, { recursive: true });
    await fs.rm(absPath, { recursive: true, force: true });
  }
  // Age in the trash counts from deletion, not from the file's last edit.
  // A trashed symlink is stamped itself (pruning reads lstat): its relative target may no
  // longer resolve from the trash, and utimes would follow it.
  const now = new Date();
  if ((await fs.lstat(dest)).isSymbolicLink()) await fs.lutimes(dest, now, now);
  else await fs.utimes(dest, now, now);
  return dest;
}

/**
 * Deletes trash entries older than `maxAgeMs` (by modification time). Returns how many
 * entries were removed; a missing trash directory is not an error.
 */
export async function pruneTrash(
  workspaceRoot: string,
  maxAgeMs: number = TRASH_MAX_AGE_MS,
  now: number = Date.now(),
): Promise<number> {
  const dir = trashDir(workspaceRoot);
  let entries: string[];
  try {
    entries = await fs.readdir(dir);
  } catch (err) {
    if ((err as { code?: string }).code === "ENOENT") return 0;
    throw err;
  }
  let removed = 0;
  for (const name of entries) {
    const full = path.join(dir, name);
    const stat = await fs.lstat(full);
    if (now - stat.mtimeMs > maxAgeMs) {
      await fs.rm(full, { recursive: true, force: true });
      removed++;
    }
  }
  return removed;
}
