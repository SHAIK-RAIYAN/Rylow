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
 * Appends one prompt to the history file. Returns an error message when it
 * could not be saved (the caller shows it once); a secret-looking, empty or
 * oversized entry is skipped on purpose and is not an error.
 */
export function appendHistory(
  file: HistoryFile,
  text: string,
  now = Date.now(),
): string | undefined {
  if (!text.trim() || text.length > MAX_ENTRY_CHARS || looksSecret(text)) return undefined;
  try {
    fs.mkdirSync(path.dirname(file.path), { recursive: true });
    const entry: HistoryLine = { ws: file.workspace, text, ts: now };
    fs.appendFileSync(file.path, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    compactIfLarge(file);
    return undefined;
  } catch (err) {
    return `Could not save prompt history: ${err instanceof Error ? err.message : String(err)}`;
  }
}

/** Keeps the last HISTORY_LIMIT entries of every workspace once the file grows large. */
function compactIfLarge(file: HistoryFile): void {
  // Minimum valid JSONL entry (`{"ws":"","text":"","ts":0}\n`) is 30 bytes,
  // so smaller files cannot reach COMPACT_AT_LINES and need not be read.
  if (fs.statSync(file.path).size < COMPACT_AT_LINES * 30) return;
  const raw = fs.readFileSync(file.path, "utf8");
  if (raw.split("\n").length < COMPACT_AT_LINES) return;
  const kept = new Map<string, HistoryLine[]>();
  for (const l of parseLines(raw)) {
    const list = kept.get(l.ws) ?? [];
    list.push(l);
    kept.set(l.ws, list);
  }
  const all = [...kept.values()]
    .flatMap((list) => list.slice(-HISTORY_LIMIT))
    .sort((a, b) => a.ts - b.ts);
  const tmp = `${file.path}.tmp`;
  fs.writeFileSync(tmp, `${all.map((l) => JSON.stringify(l)).join("\n")}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file.path);
}
