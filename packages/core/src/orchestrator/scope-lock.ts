/**
 * File scope locking and conflict detection for subagents.
 * Normative reference: CANONICAL_SPEC §8, MULTI_AGENT §8.2
 */

/**
 * Checks whether two glob or path patterns overlap.
 * Per MULTI_AGENT §8.2: Ambiguous overlap counts as overlap.
 */
export function doPatternsOverlap(p1: string, p2: string): boolean {
  // Normalize path separators and remove leading ./
  const a = p1.replace(/\\/g, "/").replace(/^\.\//, "").trim();
  const b = p2.replace(/\\/g, "/").replace(/^\.\//, "").trim();

  // 1. Exact match
  if (a === b) return true;

  // 2. Global wildcard matches anything
  if (
    a === "**" ||
    a === "*" ||
    a === "**/*" ||
    b === "**" ||
    b === "*" ||
    b === "**/*" ||
    a === "" ||
    b === ""
  ) {
    return true;
  }

  // 3. Extract directory roots before wildcards
  const aBase = a.replace(/\/\*\*?.*$/, "");
  const bBase = b.replace(/\/\*\*?.*$/, "");

  // If one is a recursive wildcard on a directory:
  if (a.includes("*") || b.includes("*")) {
    // If the base directories match (e.g. "src/**" and "src/*.ts")
    if (aBase === bBase) return true;

    // If one base directory is a parent of the other (e.g. "src/**" and "src/auth/**" or "src/auth/token.ts")
    if (a.includes("**") && (bBase === aBase || bBase.startsWith(`${aBase}/`))) {
      return true;
    }
    if (b.includes("**") && (aBase === bBase || aBase.startsWith(`${bBase}/`))) {
      return true;
    }

    // Extension wildcard overlaps (e.g. "*.ts" or "**/*.ts" and "src/auth.ts")
    if (a.startsWith("*.") || a.startsWith("**/*.")) {
      const ext = a.split(".").pop();
      if (ext && b.endsWith(`.${ext}`)) return true;
    }
    if (b.startsWith("*.") || b.startsWith("**/*.")) {
      const ext = b.split(".").pop();
      if (ext && a.endsWith(`.${ext}`)) return true;
    }

    // Single folder wildcard (e.g. "src/*" and "src/index.ts")
    if (a.endsWith("/*") && b.startsWith(`${aBase}/`)) {
      const sub = b.slice(aBase.length + 1);
      if (!sub.includes("/")) return true;
    }
    if (b.endsWith("/*") && a.startsWith(`${bBase}/`)) {
      const sub = a.slice(bBase.length + 1);
      if (!sub.includes("/")) return true;
    }
  }

  // 4. Literal paths that don't match and have no wildcards do not overlap
  return false;
}

/**
 * Checks whether a concrete file path is covered by any of the declared scope patterns.
 */
export function isFileInScope(patterns: string[], filePath: string): boolean {
  if (patterns.length === 0) return false;
  const normFile = filePath.replace(/\\/g, "/").replace(/^\.\//, "").trim();

  for (const pat of patterns) {
    const normPat = pat.replace(/\\/g, "/").replace(/^\.\//, "").trim();

    if (normPat === "**" || normPat === "*" || normPat === "**/*") return true;
    if (normPat === normFile) return true;

    if (normPat.endsWith("/**")) {
      const prefix = normPat.slice(0, -3);
      if (normFile === prefix || normFile.startsWith(`${prefix}/`)) return true;
    } else if (normPat.endsWith("/*")) {
      const prefix = normPat.slice(0, -2);
      if (normFile.startsWith(`${prefix}/`) && !normFile.slice(prefix.length + 1).includes("/")) {
        return true;
      }
    } else if (normPat.startsWith("*.") || normPat.startsWith("**/*.")) {
      const ext = normPat.split(".").pop();
      if (ext && normFile.endsWith(`.${ext}`)) return true;
    }
  }

  return false;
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
