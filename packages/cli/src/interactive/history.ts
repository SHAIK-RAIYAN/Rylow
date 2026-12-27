import * as fs from "node:fs";
import * as path from "node:path";
import { redactSecrets } from "@rylow/core";

/** Entries kept per workspace. */
export const HISTORY_LIMIT = 500;
/** The file is rewritten (compacted) once it holds this many lines. */
const COMPACT_AT_LINES = 2000;
/** One entry larger than this is not stored (a pasted file is not a prompt worth recalling). */
const MAX_ENTRY_CHARS = 20_000;

export interface HistoryFile {
  path: string;
  workspace: string;
}

interface HistoryLine {
  ws: string;
  text: string;
  ts: number;
}

/** The workspace key: its real absolute path, case-folded on Windows where paths are case-insensitive. */
export function workspaceKey(workspaceRoot: string): string {
  let abs = path.resolve(workspaceRoot);
  try {
    // Short (8.3) names, symlinks and different spellings of one folder are one workspace.
    abs = fs.realpathSync.native(abs);
  } catch {
    // The folder may not exist (tests, deleted workspace): the resolved path is the key.
  }
  return process.platform === "win32" ? abs.toLowerCase() : abs;
}

export function historyFile(rylowHome: string, workspaceRoot: string): HistoryFile {
  return { path: path.join(rylowHome, "history.jsonl"), workspace: workspaceKey(workspaceRoot) };
}

function parseLines(raw: string): HistoryLine[] {
  const out: HistoryLine[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const v = JSON.parse(line) as Partial<HistoryLine>;
      if (typeof v.ws === "string" && typeof v.text === "string") {
        out.push({ ws: v.ws, text: v.text, ts: typeof v.ts === "number" ? v.ts : 0 });
      }
    } catch {
      // A torn or hand-edited line is skipped; the rest of the history still loads.
    }
  }
  return out;
}

/** The last HISTORY_LIMIT prompts typed in this workspace, oldest first. */
export function loadHistory(file: HistoryFile): string[] {
  let raw: string;
  try {
    raw = fs.readFileSync(file.path, "utf8");
  } catch {
    return [];
  }
  return parseLines(raw)
    .filter((l) => l.ws === file.workspace)
    .map((l) => l.text)
    .slice(-HISTORY_LIMIT);
}

/** True when the text contains something the secret redactor would mask: such lines are never stored. */
export function looksSecret(text: string): boolean {
  return redactSecrets(text) !== text;
}

/**
 * What may be remembered of a submitted line, or undefined when nothing may.
 * `/login` or `/connect <provider> <key>` keeps only the provider: a key typed on the command
 * line must never reach the history file or the Up-arrow list, whatever its format.
 * Empty, oversized and secret-looking lines are dropped.
 */
export function sanitizeHistoryText(text: string): string | undefined {
  if (!text.trim() || text.length > MAX_ENTRY_CHARS) return undefined;
  const [first = "", second] = text.trim().split(/\s+/);
  const lowerFirst = first.toLowerCase();
  if (lowerFirst === "/login" || lowerFirst === "/connect") {
    const provider = second && !second.startsWith("--") ? second : undefined;
    return provider && !looksSecret(provider) ? `${lowerFirst} ${provider}` : lowerFirst;
  }
  return looksSecret(text) ? undefined : text;
}

/** Per-file bookkeeping so the history file is not re-read on every submission. */
const compactState = new Map<string, { lines: number; threshold: number }>();

/**
 * Appends one prompt to the history file. Returns an error message when it
 * could not be saved (the caller shows it once); a secret-looking, empty or
 * oversized entry is skipped on purpose and is not an error.
 */
export function appendHistory(
  file: HistoryFile,
  rawText: string,
  now = Date.now(),
): string | undefined {
  const text = sanitizeHistoryText(rawText);
  if (text === undefined) return undefined;
  try {
    fs.mkdirSync(path.dirname(file.path), { recursive: true });
    const entry: HistoryLine = { ws: file.workspace, text, ts: now };
    fs.appendFileSync(file.path, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  } catch (err) {
    return `Could not save prompt history: ${err instanceof Error ? err.message : String(err)}`;
  }
  try {
    compactIfLarge(file);
  } catch {
    // The prompt is saved; a compaction that failed (a busy file, a full disk) is tried again later.
  }
  return undefined;
}

/** True when this process now holds the lock file kept next to the history while it is compacted. */
function acquireLock(lock: string): boolean {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.closeSync(fs.openSync(lock, "wx"));
      return true;
    } catch {
      try {
        // A lock older than 30 s belongs to a crashed instance.
        if (Date.now() - fs.statSync(lock).mtimeMs < 30_000) return false;
        fs.rmSync(lock, { force: true });
      } catch {
        return false;
      }
    }
  }
  return false;
}

/**
 * Keeps the last HISTORY_LIMIT entries of every workspace once the file grows
 * large. The file is read once per process; after that the line count is
 * tracked in memory, and the next compaction waits until the file has grown
 * 500 lines past what compaction left (many workspaces keep it above the base
 * threshold, which would otherwise rewrite the file on every submission).
 */
function compactIfLarge(file: HistoryFile): void {
  let st = compactState.get(file.path);
  if (st) {
    st.lines += 1;
  } else {
    // Minimum valid JSONL entry (`{"ws":"","text":"","ts":0}\n`) is 30 bytes,
    // so smaller files cannot reach COMPACT_AT_LINES and need not be read.
    const size = fs.statSync(file.path).size;
    const lines =
      size < COMPACT_AT_LINES * 30 ? 0 : fs.readFileSync(file.path, "utf8").split("\n").length;
    st = { lines, threshold: COMPACT_AT_LINES };
    compactState.set(file.path, st);
  }
  if (st.lines < st.threshold) return;
  const kept = compactHistoryFile(file.path);
  if (kept < 0) {
    // Another instance is compacting: look again after a few more entries.
    st.threshold = st.lines + 50;
    return;
  }
  st.lines = kept;
  st.threshold = Math.max(COMPACT_AT_LINES, kept + 500);
}

/**
 * Rewrites the file with the last HISTORY_LIMIT entries of each workspace.
 * Safe next to other Rylow instances: a lock file keeps two compactions apart,
 * the temp name is unique, and lines other instances appended while it ran are
 * copied over before the swap. Returns the number of lines kept, or -1 when
 * another instance holds the lock.
 */
export function compactHistoryFile(
  filePath: string,
  /** Test seam: runs between reading the file and writing its replacement. */
  afterRead?: () => void,
): number {
  const lock = `${filePath}.lock`;
  if (!acquireLock(lock)) return -1;
  const tmp = `${filePath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    const before = fs.readFileSync(filePath);
    const kept = new Map<string, HistoryLine[]>();
    for (const l of parseLines(before.toString("utf8"))) {
      const list = kept.get(l.ws) ?? [];
      list.push(l);
      kept.set(l.ws, list);
    }
    const all = [...kept.values()]
      .flatMap((list) => list.slice(-HISTORY_LIMIT))
      .sort((a, b) => a.ts - b.ts);
    afterRead?.();
    fs.writeFileSync(tmp, all.map((l) => `${JSON.stringify(l)}\n`).join(""), { mode: 0o600 });
    // Lines other instances appended since the read are carried over. A line the
    // read cut in half was skipped above, so the carried part starts at its beginning.
    const now = fs.readFileSync(filePath);
    if (now.length > before.length) {
      const from =
        before[before.length - 1] === 0x0a ? before.length : before.lastIndexOf(0x0a) + 1;
      fs.appendFileSync(tmp, now.subarray(from));
    }
    fs.renameSync(tmp, filePath);
    return all.length;
  } finally {
    fs.rmSync(tmp, { force: true });
    fs.rmSync(lock, { force: true });
  }
}
