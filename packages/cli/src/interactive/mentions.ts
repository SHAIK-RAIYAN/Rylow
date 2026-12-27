import * as fs from "node:fs";
import * as path from "node:path";
import type { AutocompleteState, ComposerState } from "@rylow/tui";
import type { FileIndex } from "./file-index.js";

/** `@path`, or `@"path with spaces"`, at the start of the text or after whitespace. */
const MENTION_RE = /(^|\s)@(?:"([^"\n]+)"|([^\s@"]+))/g;

/** Largest file a mention may point at before the note says it is big. */
export const BIG_FILE_BYTES = 200_000;

/** The @token the cursor is in (from the "@" to the cursor), or undefined. */
export function mentionAt(
  buffer: string,
  cursor: number,
): { start: number; query: string } | undefined {
  const before = buffer.slice(0, cursor);
  const m = /(^|\s)@("?)([^\s@"]*)$/.exec(before);
  if (!m) return undefined;
  const start = (m.index ?? 0) + (m[1]?.length ?? 0);
  return { start, query: m[3] ?? "" };
}

/** The file list for the "@" under the cursor, or null when the cursor is not in a mention. */
export function mentionPopup(composer: ComposerState, index: FileIndex): AutocompleteState | null {
  if (composer.search || composer.historyIndex !== -1) return null;
  const at = mentionAt(composer.buffer, composer.cursor);
  if (!at) return null;
  const files = index.search(at.query);
  if (files.length === 0 && !index.ready) {
    return {
      prefix: `@${at.query}`,
      kind: "file",
      selectedIndex: 0,
      items: [{ command: "Indexing files…", description: "" }],
    };
  }
  return {
    prefix: `@${at.query}`,
    kind: "file",
    selectedIndex: 0,
    items: files.map((f) => ({ command: f, description: "" })),
  };
}

/** Puts the chosen path in place of the typed "@query" (quoted when it has spaces) and a space after it. */
export function insertMention(composer: ComposerState, file: string): void {
  const at = mentionAt(composer.buffer, composer.cursor);
  if (!at) return;
  const text = /\s/.test(file) ? `@"${file}" ` : `@${file} `;
  composer.buffer =
    composer.buffer.slice(0, at.start) + text + composer.buffer.slice(composer.cursor);
  composer.cursor = at.start + text.length;
}

/** Files named with @ in a prompt that exist inside the workspace, in order, once each. */
export function mentionedFiles(text: string, root: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of text.matchAll(MENTION_RE)) {
    const rel = (m[2] ?? m[3] ?? "").replace(/[.,;:!?)\]]+$/, "");
    if (!rel) continue;
    const abs = path.resolve(root, rel);
    const inside = path.relative(root, abs);
    if (inside === "" || inside.startsWith("..") || path.isAbsolute(inside)) continue;
    let ok = false;
    try {
      ok = fs.statSync(abs).isFile();
    } catch {
      ok = false;
    }
    const key = inside.split(path.sep).join("/");
    if (ok && !seen.has(key)) {
      seen.add(key);
      out.push(key);
    }
  }
  return out;
}

/**
 * The prompt the model gets: the person's text, with a short note naming the files they
 * pointed at. Files are not read into the prompt; the model reads what it needs.
 */
export function withMentionNote(text: string, root: string): string {
  const files = mentionedFiles(text, root);
  if (files.length === 0) return text;
  const big = files.filter((f) => {
    try {
      return fs.statSync(path.resolve(root, f)).size > BIG_FILE_BYTES;
    } catch {
      return false;
    }
  });
  const large = big.length ? ` (large: ${big.join(", ")}; read only the parts you need)` : "";
  return `Referenced files: ${files.join(", ")}${large}\n\n${text}`;
}
