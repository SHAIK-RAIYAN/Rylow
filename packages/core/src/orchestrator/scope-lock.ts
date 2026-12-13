/**
 * File scope locking and conflict detection for subagents.
 * Normative reference: CANONICAL_SPEC §8, MULTI_AGENT §8.2
 */

import picomatch from "picomatch";

/** Paths compare case-insensitively on Windows, where the file system does. */
const NOCASE = process.platform === "win32";

/** Forward slashes, no leading ./, and "dir/" meaning everything under dir. */
function normalizePattern(p: string): string {
  const n = p.replace(/\\/g, "/").replace(/^\.\//, "").trim();
  return n.endsWith("/") ? `${n}**` : n;
}

function normalizePath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "").trim();
}

/** True when `a` equals `b` or is a parent directory of it. */
function isDirPrefix(a: string, b: string): boolean {
  const x = NOCASE ? a.toLowerCase() : a;
  const y = NOCASE ? b.toLowerCase() : b;
  return x === y || y.startsWith(`${x.replace(/\/+$/, "")}/`);
}

/**
 * Whether a literal path is matched by a glob. A glob without a slash (*.ts) also counts
 * anywhere in the tree here: for overlap detection, ambiguity must read as overlap.
 */
function globMatchesPath(glob: string, literal: string, anywhere: boolean): boolean {
  return picomatch.isMatch(literal, glob, {
    dot: true,
    nocase: NOCASE,
    matchBase: anywhere && !glob.includes("/"),
  });
}

/**
 * Checks whether two glob or path patterns overlap.
 * Per MULTI_AGENT §8.2: Ambiguous overlap counts as overlap.
 */
export function doPatternsOverlap(p1: string, p2: string): boolean {
  const a = normalizePattern(p1);
  const b = normalizePattern(p2);
  if (a === "" || b === "" || a === b) return true;

  const sa = picomatch.scan(a);
  const sb = picomatch.scan(b);
  if (!sa.isGlob && !sb.isGlob) return NOCASE ? a.toLowerCase() === b.toLowerCase() : false;
  // A literal path against a glob: overlap exactly when the glob matches it.
  if (!sa.isGlob) return globMatchesPath(b, a, true);
  if (!sb.isGlob) return globMatchesPath(a, b, true);
  // Two globs: they can match a common file when one's fixed directory contains the other's.
  if (sa.base === "" || sb.base === "") return true;
  return isDirPrefix(sa.base, sb.base) || isDirPrefix(sb.base, sa.base);
}

/**
 * Checks whether a concrete file path is covered by any of the declared scope patterns.
 * Exact: "*.md" covers only top-level markdown files, "src/**" everything under src.
 */
export function isFileInScope(patterns: string[], filePath: string): boolean {
  if (patterns.length === 0) return false;
  const file = normalizePath(filePath);
  if (file === "" || file.split("/").includes("..")) return false;
  return patterns.some((pat) => {
    const norm = normalizePattern(pat);
    if (norm === "") return false;
    return picomatch.isMatch(file, norm, { dot: true, nocase: NOCASE });
  });
}

export interface ScopeConflict {
  agentId: string;
  pattern: string;
  conflictPattern: string;
}

/**
 * In-memory table of file scope locks held by active writer subagents.
 */
export class ScopeLockTable {
  private readonly locks = new Map<string, string[]>();

  /**
   * Check if any candidate pattern conflicts with currently held locks.
   */
  findConflict(agentId: string, patterns: string[]): ScopeConflict | null {
    for (const [heldId, heldPatterns] of this.locks.entries()) {
      if (heldId === agentId) continue;
      for (const p of patterns) {
        for (const hp of heldPatterns) {
          if (doPatternsOverlap(p, hp)) {
            return {
              agentId: heldId,
              pattern: p,
              conflictPattern: hp,
            };
          }
        }
      }
    }
    return null;
  }

  /**
   * Acquire locks for an agent. Throws if a conflict is detected.
   */
  acquire(agentId: string, patterns: string[]): void {
    const conflict = this.findConflict(agentId, patterns);
    if (conflict) {
      throw new Error(
        `POLICY_DENIED: Conflicting write scopes detected between subagents on pattern '${conflict.pattern}' (overlaps with '${conflict.conflictPattern}' locked by subagent '${conflict.agentId}').`,
      );
    }
    this.locks.set(agentId, [...patterns]);
  }

  /**
   * Release locks held by an agent.
   */
  release(agentId: string): void {
    this.locks.delete(agentId);
  }

  /**
   * Check if a file is within scope.
   */
  isFileInScope(patterns: string[], filePath: string): boolean {
    return isFileInScope(patterns, filePath);
  }

  /**
   * Return list of all active lock entries.
   */
  getHeldLocks(): Array<{ agentId: string; patterns: string[] }> {
    return Array.from(this.locks.entries()).map(([agentId, patterns]) => ({
      agentId,
      patterns: [...patterns],
    }));
  }

  /**
   * Clear all locks.
   */
  clear(): void {
    this.locks.clear();
  }
}
