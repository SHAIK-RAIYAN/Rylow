/**
 * Path, command and URL extraction for policy checks. Every tool names its targets
 * differently (`path`, `file`, `from`/`to`, `items[].path`, paths inside a patch body), so
 * rules and the credential guard read them through these helpers instead of `args.path`.
 */

const PATH_KEYS = [
  "path",
  "file",
  "file_path",
  "filepath",
  "from",
  "to",
  "src",
  "source",
  "dest",
  "destination",
  "target",
  "dir",
  "directory",
  "cwd",
  "worktree",
];

const PATH_LIST_KEYS = ["paths", "files", "items"];

/** Paths named by an apply_patch body (codex-style markers and unified-diff headers). */
export function pathsInPatch(patch: string): string[] {
  const out: string[] = [];
  for (const line of patch.split(/\r?\n/)) {
    const m =
      /^\*\*\*\s*(?:Add File|Update File|Delete File|Move to):\s*(.+?)\s*$/i.exec(line) ??
      /^(?:---|\+\+\+)\s+(?:[ab]\/)?(\S.*?)(?:\t.*)?$/.exec(line);
    const p = m?.[1];
    if (p && p !== "/dev/null") out.push(p);
  }
  return out;
}

/** Every filesystem path a tool call touches, as given (not normalized). */
export function pathsOf(args: unknown): string[] {
  if (!args || typeof args !== "object") return [];
  const obj = args as Record<string, unknown>;
  const out: string[] = [];
  for (const key of PATH_KEYS) {
    const v = obj[key];
    if (typeof v === "string" && v) out.push(v);
  }
  for (const key of PATH_LIST_KEYS) {
    const list = obj[key];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (typeof item === "string") out.push(item);
      else if (item && typeof item === "object") {
        const p = (item as Record<string, unknown>).path ?? (item as Record<string, unknown>).file;
        if (typeof p === "string" && p) out.push(p);
      }
    }
  }
  for (const key of ["patch", "diff"]) {
    const v = obj[key];
    if (typeof v === "string") out.push(...pathsInPatch(v));
  }
  return out;
}

/** Quotes one argv element for display and matching, like a POSIX shell would. */
function quoteArg(a: string): string {
  return /^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`;
}

/** The shell command of a tool call as one string (argv arrays are joined with quoting). */
export function commandOf(args: unknown): string {
  if (!args || typeof args !== "object") return "";
  const cmd = (args as Record<string, unknown>).command;
  if (typeof cmd === "string") return cmd;
  if (Array.isArray(cmd) && cmd.every((c) => typeof c === "string")) {
    return (cmd as string[]).map(quoteArg).join(" ");
  }
  return "";
}

/** The URL host of a tool call, or "" when it has no URL. */
export function urlHostOf(args: unknown): string {
  if (!args || typeof args !== "object") return "";
  const u = (args as Record<string, unknown>).url;
  if (typeof u !== "string") return "";
  try {
    return new URL(u).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/**
 * Slash-normalized path without `./` prefixes, `.` segments and `..` segments resolved
 * lexically. Lowercased on Windows, where paths are case-insensitive.
 */
export function normalizePolicyPath(
  p: string,
  caseInsensitive = process.platform === "win32",
): string {
  const slashed = p.replace(/\\/g, "/");
  const absolute = slashed.startsWith("/") || /^[A-Za-z]:\//.test(slashed);
  const parts: string[] = [];
  for (const seg of slashed.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (parts.length > 0 && parts[parts.length - 1] !== "..") parts.pop();
      else if (!absolute) parts.push("..");
      continue;
    }
    parts.push(seg);
  }
  let out = parts.join("/");
  if (slashed.startsWith("/")) out = `/${out}`;
  if (out === "") out = ".";
  return caseInsensitive ? out.toLowerCase() : out;
}

/** Compiles a glob (`*`, `**`, `?`) to an anchored regex; `*` stays inside one path segment. */
export function globToRegExp(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i] ?? "";
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        i++;
        if (glob[i + 1] === "/") {
          i++;
          re += "(?:.*/)?";
        } else re += ".*";
      } else re += "[^/]*";
    } else if (ch === "?") re += "[^/]";
    else re += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

/**
 * Path-rule match: the legacy trailing-`*` prefix form plus real globs, on normalized paths
 * (so `./src/a.ts`, `src//a.ts` and `src/x/../a.ts` all match `src/a.ts`).
 */
export function matchesPathPattern(pattern: string, target: string): boolean {
  if (pattern === "*") return true;
  const p = normalizePolicyPath(pattern);
  const t = normalizePolicyPath(target);
  if (p === t) return true;
  if (pattern.endsWith("*") && !/[*?]/.test(pattern.slice(0, -1))) {
    const raw = pattern.slice(0, -1);
    let prefix = normalizePolicyPath(raw);
    if (prefix === ".") prefix = "";
    else if (/[\\/]$/.test(raw)) prefix += "/";
    return t.startsWith(prefix);
  }
  if (/[*?]/.test(p)) return globToRegExp(p).test(t);
  return false;
}
