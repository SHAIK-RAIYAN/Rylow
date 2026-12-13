import type { Dirent } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import picomatch from "picomatch";
import { isSecretPath } from "./path-jail.js";

interface IgnoreRule {
  /** Directory holding the .gitignore the rule came from. */
  base: string;
  negate: boolean;
  dirOnly: boolean;
  match: (relPath: string) => boolean;
}

/** Parses one .gitignore file's text into rules relative to `base`. */
export function parseGitignore(text: string, base: string): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.replace(/\s+$/, "");
    if (line === "" || line.startsWith("#")) continue;
    const negate = line.startsWith("!");
    if (negate) line = line.slice(1);
    if (line.startsWith("\\")) line = line.slice(1);
    const dirOnly = line.endsWith("/");
    if (dirOnly) line = line.replace(/\/+$/, "");
    if (line === "") continue;
    // A slash at the start or middle anchors the pattern to the .gitignore's directory.
    const anchored = line.includes("/");
    const glob = anchored ? line.replace(/^\/+/, "") : `**/${line}`;
    const match = picomatch(glob, { dot: true, nocase: process.platform === "win32" });
    rules.push({ base, negate, dirOnly, match });
  }
  return rules;
}

async function readRules(dir: string): Promise<IgnoreRule[]> {
  try {
    return parseGitignore(await fs.readFile(path.join(dir, ".gitignore"), "utf8"), dir);
  } catch {
    return [];
  }
}

/**
 * The .gitignore rules in effect for one directory: its own file plus every ancestor's up to
 * the workspace root. The last matching rule wins, so `!pattern` re-includes a path.
 */
export class GitIgnore {
  private constructor(private readonly rules: IgnoreRule[]) {}

  /** Loads .gitignore files from `workspaceRoot` down to (and including) `dir`. */
  static async forDir(workspaceRoot: string, dir: string): Promise<GitIgnore> {
    const rel = path.relative(workspaceRoot, dir);
    const chain =
      rel.startsWith("..") || path.isAbsolute(rel)
        ? [dir]
        : [
            workspaceRoot,
            ...rel
              .split(path.sep)
              .filter(Boolean)
              .map((_, i, parts) => path.join(workspaceRoot, ...parts.slice(0, i + 1))),
          ];
    const rules: IgnoreRule[] = [];
    for (const d of chain) rules.push(...(await readRules(d)));
    return new GitIgnore(rules);
  }

  /** Rules for a subdirectory: these plus the subdirectory's own .gitignore. */
  async descend(dir: string): Promise<GitIgnore> {
    const own = await readRules(dir);
    return own.length === 0 ? this : new GitIgnore([...this.rules, ...own]);
  }

  ignores(absPath: string, isDir: boolean): boolean {
    let ignored = false;
    for (const rule of this.rules) {
      if (rule.dirOnly && !isDir) continue;
      const rel = path.relative(rule.base, absPath).replace(/\\/g, "/");
      if (rel === "" || rel.startsWith("..")) continue;
      if (rule.match(rel)) ignored = !rule.negate;
    }
    return ignored;
  }
}

export interface WalkOptions {
  /** Directory names never entered (in addition to .gitignore rules). */
  skipDirs: ReadonlySet<string>;
  /** Skip secret files (.env, keys) entirely. */
  skipSecrets: boolean;
}

/**
 * Walks files under `dir` in sorted order: honors .gitignore (with negation), never follows
 * symlinks (so link loops terminate and nothing outside the jail is reached), and skips
 * `skipDirs`. `onFile` returns false to stop the walk.
 */
export async function walkFiles(
  dir: string,
  workspaceRoot: string,
  options: WalkOptions,
  onFile: (fullPath: string, dirent: Dirent) => boolean | Promise<boolean>,
): Promise<void> {
  async function walk(current: string, ignore: GitIgnore): Promise<boolean> {
    let entries: Dirent[];
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch {
      return true;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (entry.isSymbolicLink() || options.skipDirs.has(entry.name)) continue;
      const fullPath = path.join(current, entry.name);
      if (options.skipSecrets && isSecretPath(fullPath)) continue;
      if (entry.isDirectory()) {
        if (ignore.ignores(fullPath, true)) continue;
        if (!(await walk(fullPath, await ignore.descend(fullPath)))) return false;
      } else if (entry.isFile()) {
        if (ignore.ignores(fullPath, false)) continue;
        if (!(await onFile(fullPath, entry))) return false;
      }
    }
    return true;
  }
  await walk(dir, await GitIgnore.forDir(workspaceRoot, dir));
}
