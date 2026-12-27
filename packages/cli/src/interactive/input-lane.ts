import { type Line, type RenderCtx, stringWidth, truncateLine } from "@rylow/tui";
import { mentionAt } from "./mentions.js";
import type { InteractiveState } from "./types.js";

/** Most queued prompts listed above the composer; the rest are counted. */
const QUEUED_SHOWN = 3;

/**
 * The status line's left hint, by what the person is doing. Short, and only what works:
 * empty prompt "? for shortcuts", typing "Enter send · Shift+Enter newline", "/" "Tab complete",
 * "@" "Tab insert file". While a turn runs the working row owns the hint, so none here.
 */
export function composerHint(state: InteractiveState, renderCtx: RenderCtx): string {
  if (state.isRunning) return "";
  const c = state.composer;
  if (c.search) return "";
  const dot = renderCtx.caps.unicode === "ascii" ? "|" : "·";
  if (c.shellMode) return `Enter run ${dot} Backspace exit`;
  if (c.buffer === "") return "? for shortcuts";
  if (mentionAt(c.buffer, c.cursor)) return "Tab insert file";
  const popup = state.autocomplete;
  if (c.buffer.trimStart().startsWith("/") && popup && popup.items.length > 0) {
    return "Tab complete";
  }
  return `Enter send ${dot} Shift+Enter newline`;
}

/** One dim "Queued: ..." row per prompt typed while a turn runs (oldest first, one line each). */
export function queuedRows(state: InteractiveState, renderCtx: RenderCtx): Line[] {
  const queue = state.queuedPrompts;
  if (queue.length === 0) return [];
  const rows: Line[] = [];
  const shown = queue.slice(-QUEUED_SHOWN);
  const hidden = queue.length - shown.length;
  const room = Math.max(10, renderCtx.width - 3);
  if (hidden > 0) rows.push([{ text: `  Queued: +${hidden} earlier`, style: "text.subtle" }]);
  const lastIndex = shown.length - 1;
  for (const [i, prompt] of shown.entries()) {
    const firstLine = prompt.split("\n")[0]?.trim() ?? "";
    const more = prompt.includes("\n") ? " …" : "";
    // The newest one says how to take it back (when nothing is typed, Esc and Up do that).
    const edit = i === lastIndex && state.composer.buffer === "" ? "  (Esc to edit)" : "";
    const row: Line = [{ text: `  Queued: ${firstLine}${more}${edit}`, style: "text.subtle" }];
    rows.push(stringWidth(row[0]?.text ?? "") > room ? truncateLine(row, room) : row);
  }
  return rows;
}
