import { canonicalWorkspaceRoot } from "@rylow/sandbox";

export interface ReadRecord {
  path: string;
  sha256: string;
  mtimeMs: number;
}

/** Map key for a path: forward slashes, and case-folded on Windows (case-insensitive FS). */
function keyOf(relPath: string): string {
  const key = relPath.replace(/\\/g, "/");
  return process.platform === "win32" ? key.toLowerCase() : key;
}

export class ReadTracker {
  private records = new Map<string, ReadRecord>();

  record(relPath: string, sha256: string, mtimeMs: number): void {
    this.records.set(keyOf(relPath), { path: relPath.replace(/\\/g, "/"), sha256, mtimeMs });
  }

  get(relPath: string): ReadRecord | undefined {
    return this.records.get(keyOf(relPath));
  }

  has(relPath: string): boolean {
    return this.records.has(keyOf(relPath));
  }

  remove(relPath: string): void {
    this.records.delete(keyOf(relPath));
  }

  clear(): void {
    this.records.clear();
  }
}

export const defaultReadTracker = new ReadTracker();

const trackers = new Map<string, ReadTracker>();

/**
 * Read tracker for a workspace root. Subagents run in-process with their own worktree as
 * root, so records for `src/a.ts` there never mix with the parent workspace's `src/a.ts`.
 */
export function trackerForRoot(workspaceRoot: string): ReadTracker {
  const key = keyOf(canonicalWorkspaceRoot(workspaceRoot));
  let t = trackers.get(key);
  if (!t) {
    t = new ReadTracker();
    trackers.set(key, t);
  }
  return t;
}
