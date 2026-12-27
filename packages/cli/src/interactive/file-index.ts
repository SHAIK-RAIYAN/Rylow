import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

/** Most files kept in the index; a bigger tree is cut off here (the rest is still reachable by typing the path). */
export const FILE_INDEX_CAP = 20_000;

/** Folders never worth offering, with or without a .gitignore. */
const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  ".next",
  ".turbo",
  ".cache",
  "dist",
  "build",
  "coverage",
  "target",
  "__pycache__",
  ".venv",
  "venv",
]);

interface IgnoreRule {
  negate: boolean;
  test: (rel: string, isDir: boolean) => boolean;
}

const DOUBLE_STAR_SLASH = "\u0000";
const DOUBLE_STAR = "\u0001";

/** Turns one .gitignore line into a test on a forward-slash relative path, or undefined for a blank or comment. */
export function gitignoreRule(raw: string): IgnoreRule | undefined {
  let line = raw.replace(/\r$/, "");
  if (!line.trim() || line.startsWith("#")) return undefined;
  line = line.replace(/(?<!\\)\s+$/, "");
  let negate = false;
  if (line.startsWith("!")) {
    negate = true;
    line = line.slice(1);
  }
  const dirOnly = line.endsWith("/");
  if (dirOnly) line = line.slice(0, -1);
  const anchored = line.includes("/");
  line = line.replace(/^\//, "");
  const body = line
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*\//g, DOUBLE_STAR_SLASH)
    .replace(/\*\*/g, DOUBLE_STAR)
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]")
    .replaceAll(DOUBLE_STAR_SLASH, "(?:.*/)?")
    .replaceAll(DOUBLE_STAR, ".*");
  const re = new RegExp(anchored ? `^${body}(?:/.*)?$` : `^(?:.*/)?${body}(?:/.*)?$`);
  // A directory-only rule never matches a file itself (the walk skips the directory instead).
  return { negate, test: (rel, isDir) => (dirOnly && !isDir ? false : re.test(rel)) };
}

/** Lists workspace files by walking the tree with the root .gitignore (used outside a git checkout). */
export function walkFiles(root: string, cap = FILE_INDEX_CAP): string[] {
  const rules: IgnoreRule[] = [];
  try {
    for (const l of fs.readFileSync(path.join(root, ".gitignore"), "utf8").split("\n")) {
      const r = gitignoreRule(l);
      if (r) rules.push(r);
    }
  } catch {
    // no .gitignore
  }
  const ignored = (rel: string, isDir: boolean): boolean => {
    let hit = false;
    for (const r of rules) if (r.test(rel, isDir)) hit = !r.negate;
    return hit;
  };
  const out: string[] = [];
  const stack: string[] = [""];
  while (stack.length > 0 && out.length < cap) {
    const rel = stack.pop() as string;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name) || ignored(childRel, true)) continue;
        stack.push(childRel);
      } else if (e.isFile() && !ignored(childRel, false)) {
        out.push(childRel);
        if (out.length >= cap) break;
      }
    }
  }
  return out.sort();
}

/** Files git knows (tracked, plus untracked that are not ignored), or undefined outside a git checkout. */
function gitFiles(root: string, cap: number): Promise<string[] | undefined> {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      { cwd: root, maxBuffer: 64 * 1024 * 1024, timeout: 10_000, windowsHide: true },
      (err, stdout) => {
        if (err) return resolve(undefined);
        const files = String(stdout)
          .split("\0")
          .filter((f) => f && !f.split("/").some((p) => SKIP_DIRS.has(p)));
        resolve(files.slice(0, cap));
      },
    );
  });
}

/** Score of `query` as a fuzzy subsequence of `file` (higher is better), or -1 for no match. */
export function fuzzyScore(query: string, file: string): number {
  if (!query) return 1;
  const q = query.toLowerCase();
  const f = file.toLowerCase();
  const base = f.lastIndexOf("/") + 1;
  let score = 0;
  let at = 0;
  let prev = -2;
  for (const c of q) {
    const i = f.indexOf(c, at);
    if (i === -1) return -1;
    score += 1;
    if (i === prev + 1) score += 3; // consecutive
    if (i === 0 || "/._-".includes(f[i - 1] ?? "")) score += 2; // start of a path part
    if (i >= base) score += 1; // in the file name
    prev = i;
    at = i + 1;
  }
  if (f.slice(base).startsWith(q)) score += 8;
  else if (f.slice(base).includes(q)) score += 5;
  else if (f.includes(q)) score += 2;
  // Shorter paths first among equals.
  return score - file.length / 200;
}

/** Workspace files for @mentions: built once in the background, refreshed on demand. */
export class FileIndex {
  private files: string[] = [];
  private building: Promise<void> | undefined;
  private built = false;

  constructor(
    private readonly root: string,
    private readonly cap = FILE_INDEX_CAP,
  ) {}

  /** True once a first build has finished. */
  get ready(): boolean {
    return this.built;
  }

  get size(): number {
    return this.files.length;
  }

  /** Starts the build (once) and resolves when it is done; never rejects. */
  start(): Promise<void> {
    if (!this.building) this.building = this.build();
    return this.building;
  }

  /** Builds the index again (e.g. after the agent created files). */
  refresh(): Promise<void> {
    this.building = this.build();
    return this.building;
  }

  private async build(): Promise<void> {
    try {
      this.files = (await gitFiles(this.root, this.cap)) ?? walkFiles(this.root, this.cap);
    } catch {
      this.files = [];
    }
    this.built = true;
  }

  /** The best `limit` files for what was typed after the "@". */
  search(query: string, limit = 20): string[] {
    const scored: Array<[number, string]> = [];
    for (const f of this.files) {
      const s = fuzzyScore(query, f);
      if (s >= 0) scored.push([s, f]);
    }
    scored.sort((a, b) => b[0] - a[0] || (a[1] < b[1] ? -1 : 1));
    return scored.slice(0, limit).map(([, f]) => f);
  }
}
