import { statSync } from "node:fs";
import * as path from "node:path";
import { canonicalWorkspaceRoot, resolveInJail } from "@rylow/sandbox";

/** Splits a command line into top-level segments at &&, ||, ; and newlines (quotes respected). */
function splitSegments(command: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: string | null = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i] as string;
    if (quote) {
      cur += c;
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      cur += c;
      continue;
    }
    const two = command.slice(i, i + 2);
    if (two === "&&" || two === "||") {
      out.push(cur);
      cur = "";
      i++;
      continue;
    }
    if (c === ";" || c === "\n") {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

const CD = /^(?:cd|chdir|pushd|set-location|sl)(?:\s+(.*))?$/i;

function unquote(arg: string): string | undefined {
  let a = arg.trim();
  a = a.replace(/^(-path|-literalpath|\/d)\s+/i, "");
  if ((a.startsWith('"') && a.endsWith('"')) || (a.startsWith("'") && a.endsWith("'"))) {
    a = a.slice(1, -1);
  }
  if (a === "" || a === "-" || a.startsWith("~") || /[$`*?|<>&(){}]/.test(a)) return undefined;
  return a;
}

/**
 * The directory a command line leaves its shell in, found by reading its leading `cd` style
 * statements (cd, pushd, Set-Location). Only plain literal paths count: `cd -`, `cd ~`,
 * variables and anything inside a pipe or subshell are ignored. Returns an absolute path or
 * undefined when the command does not change directory.
 */
export function cwdAfterCommand(command: string, startCwd: string): string | undefined {
  let cur = startCwd;
  let changed = false;
  for (const seg of splitSegments(command)) {
    if (/^[({]/.test(seg) || seg.includes("|")) continue;
    const m = CD.exec(seg);
    if (!m) continue;
    const arg = unquote(m[1] ?? "");
    if (arg === undefined) continue;
    cur = path.resolve(cur, arg);
    changed = true;
  }
  return changed ? cur : undefined;
}

/** Per-session shell directories (workspace-relative, POSIX). */
export class ShellCwdStore {
  private readonly dirs = new Map<string, string>();

  private key(sessionId: string, root: string): string {
    return `${sessionId}\u0000${canonicalWorkspaceRoot(root)}`;
  }

  /** Workspace-relative cwd for the session ("" for the root). */
  get(sessionId: string, root: string): string {
    return this.dirs.get(this.key(sessionId, root)) ?? "";
  }

  set(sessionId: string, root: string, rel: string): void {
    if (rel === "" || rel === ".") this.dirs.delete(this.key(sessionId, root));
    else this.dirs.set(this.key(sessionId, root), rel);
  }

  clear(sessionId: string, root: string): void {
    this.dirs.delete(this.key(sessionId, root));
  }
}

export const defaultShellCwd = new ShellCwdStore();

/**
 * Validates a candidate cwd: it must exist, be a directory and sit inside the path jail.
 * Returns the workspace-relative POSIX path, or undefined.
 */
export function jailedRelDir(abs: string, workspaceRoot: string): string | undefined {
  const check = resolveInJail(abs, { workspaceRoot });
  if (!check.valid || !check.inJail) return undefined;
  try {
    if (!statSync(check.resolvedPath).isDirectory()) return undefined;
  } catch {
    return undefined;
  }
  const rel = path.relative(canonicalWorkspaceRoot(workspaceRoot), check.resolvedPath);
  return rel.replace(/\\/g, "/");
}
