import type { InputEvent, Line } from "../renderer/interface.js";
import { previousWordOffset } from "./composer.js";
import { wrapRuns } from "./markdown.js";
import type { Component, RenderCtx } from "./types.js";
import {
  boxRow,
  boxWidthFor,
  getGraphemes,
  getNextGraphemeOffset,
  getPreviousGraphemeOffset,
  graphemeWidth,
  stringWidth,
  truncateLine,
} from "./utils.js";

export interface InputModalState {
  title: string;
  buffer: string;
  cursor: number;
  placeholder?: string | undefined;
  masked?: boolean | undefined;
  /** First visible grapheme of the input row (horizontal scroll). */
  viewStart?: number | undefined;
  /** Why the last input was rejected; shown on its own wrapped row, not in the title. */
  error?: string | undefined;
}

// Control (C0/C1) and format (zero-width, bidi, ...) characters never belong in a one-line field.
const UNSAFE_CHARS = /[\p{Cc}\p{Cf}]/gu;

/** Typed or pasted text made safe for a one-line field: no escapes, controls or zero-width characters. */
export function sanitizeModalText(text: string): string {
  return text.replace(UNSAFE_CHARS, "");
}

export function createInputModalState(
  title: string,
  options?: { placeholder?: string; masked?: boolean },
): InputModalState {
  return {
    title,
    buffer: "",
    cursor: 0,
    placeholder: options?.placeholder ?? "Type here...",
    masked: options?.masked ?? false,
    viewStart: 0,
  };
}

const PREFIX = "> ";

interface InputRowLayout {
  innerWidth: number;
  boxWidth: number;
  /** Visible slice of the (masked) input. */
  visible: string;
  clippedLeft: boolean;
  clippedRight: boolean;
  viewStart: number;
  /** Column of the hardware cursor, counted from the box's left border. */
  cursorCol: number;
}

/**
 * Lays out the input row: "│ > " + left marker + window + right marker + " │".
 * The window scrolls horizontally so it always contains the cursor; a
 * marker is "…" when text is clipped on that side.
 */
function layoutInputRow(state: InputModalState, ctx?: RenderCtx): InputRowLayout {
  const boxWidth = boxWidthFor(Math.max(ctx?.width || 80, 20));
  const innerWidth = Math.max(10, boxWidth - 4);
  const windowWidth = Math.max(1, innerWidth - stringWidth(PREFIX) - 2);

  const graphemes = getGraphemes(state.buffer).map((g) => (state.masked ? "•" : g));
  const cursorIndex = getGraphemes(state.buffer.slice(0, state.cursor)).length;
  // colAt[i]: columns taken by graphemes[0..i). Every width below is one subtraction,
  // so a long paste does not make each frame quadratic.
  const colAt = new Array<number>(graphemes.length + 1);
  colAt[0] = 0;
  for (let i = 0; i < graphemes.length; i++) {
    colAt[i + 1] = (colAt[i] ?? 0) + graphemeWidth(graphemes[i] ?? "");
  }
  const widthOf = (from: number, to: number) => (colAt[to] ?? 0) - (colAt[from] ?? 0);

  let viewStart = Math.min(state.viewStart ?? 0, cursorIndex);
  // Keep one cell after the cursor inside the window.
  while (viewStart < cursorIndex && widthOf(viewStart, cursorIndex) > windowWidth - 1) viewStart++;
  // The text shrank (delete, Ctrl+U): scroll back left while more of it fits.
  while (
    viewStart > 0 &&
    widthOf(viewStart - 1, graphemes.length) <= windowWidth &&
    widthOf(viewStart - 1, cursorIndex) <= windowWidth - 1
  ) {
    viewStart--;
  }

  let end = viewStart;
  let used = 0;
  while (end < graphemes.length) {
    const w = graphemeWidth(graphemes[end] ?? "");
    if (used + w > windowWidth) break;
    used += w;
    end++;
  }

  return {
    innerWidth,
    boxWidth,
    visible: graphemes.slice(viewStart, end).join(""),
    clippedLeft: viewStart > 0,
    clippedRight: end < graphemes.length,
    viewStart,
    cursorCol: 2 + stringWidth(PREFIX) + 1 + widthOf(viewStart, cursorIndex),
  };
}

/** Column of the hardware cursor inside the modal's input row (row 1 of the box). */
export function getInputModalCursorCol(state: InputModalState, ctx?: RenderCtx): number {
  return layoutInputRow(state, ctx).cursorCol;
}

export const inputModalComponent: Component<InputModalState> = {
  id: "input-modal",
  render(state: InputModalState, ctx?: RenderCtx): Line[] {
    const isAscii = ctx?.caps?.unicode === "ascii";
    const cornerTL = isAscii ? "+" : "╭";
    const cornerTR = isAscii ? "+" : "╮";
    const cornerBL = isAscii ? "+" : "╰";
    const cornerBR = isAscii ? "+" : "╯";
    const borderH = isAscii ? "-" : "─";
    const borderV = isAscii ? "|" : "│";
    const ellipsis = isAscii ? "." : "…";

    const layout = layoutInputRow(state, ctx);
    const { boxWidth, innerWidth } = layout;
    state.viewStart = layout.viewStart;

    // Top border with title: ╭── [Title] ────────╮ (title clipped to fit)
    const title = truncateLine([{ text: state.title }], Math.max(0, boxWidth - 8))[0]?.text ?? "";
    const titleTag = ` [${title}] `;
    const rightDashes = borderH.repeat(Math.max(0, boxWidth - 4 - stringWidth(titleTag)));
    const result: Line[] = [
      [
        { text: cornerTL, style: "border" },
        { text: `${borderH.repeat(2)}${titleTag}${rightDashes}`, style: "prompt.symbol" },
        { text: cornerTR, style: "border" },
      ],
    ];

    // Input row. The hardware cursor marks the insertion point.
    const content: Line = [{ text: PREFIX, style: "prompt.symbol" }];
    if (!state.buffer) {
      content.push({ text: " " }, { text: state.placeholder || "", style: "prompt.placeholder" });
    } else {
      content.push(
        { text: layout.clippedLeft ? ellipsis : " ", style: "text.subtle" },
        { text: layout.visible, style: "prompt.text" },
      );
      const pad = innerWidth - stringWidth(PREFIX) - 2 - stringWidth(layout.visible);
      if (pad > 0) content.push({ text: " ".repeat(pad) });
      content.push({ text: layout.clippedRight ? ellipsis : " ", style: "text.subtle" });
    }
    result.push(boxRow(content, innerWidth, borderV));

    // A title cut short by a narrow box, and the reason an input was rejected,
    // get their own wrapped rows in the body.
    const fullTitle = state.title.replace(/\s+/g, " ").trim();
    if (stringWidth(fullTitle) > Math.max(0, boxWidth - 8)) {
      for (const row of wrapRuns([{ text: fullTitle, style: "text.muted" }], innerWidth)) {
        result.push(boxRow(row, innerWidth, borderV));
      }
    }
    if (state.error) {
      for (const row of wrapRuns([{ text: state.error, style: "error" }], innerWidth)) {
        result.push(boxRow(row, innerWidth, borderV));
      }
    }

    // Hint row
    result.push(
      boxRow(
        [{ text: "Press Enter to confirm · Esc to cancel", style: "text.subtle" }],
        innerWidth,
        borderV,
      ),
    );

    // Bottom border
    result.push([
      { text: cornerBL, style: "border" },
      { text: borderH.repeat(boxWidth - 2), style: "border" },
      { text: cornerBR, style: "border" },
    ]);

    return result;
  },

  handleInput(ev: InputEvent, state: InputModalState): string | "cancel" | null {
    if (ev.type === "paste") {
      const clean = sanitizeModalText(ev.text);
      state.buffer = state.buffer.slice(0, state.cursor) + clean + state.buffer.slice(state.cursor);
      state.cursor += clean.length;
      state.error = undefined;
      return null;
    }

    if (ev.type !== "key" || ev.kind === "release") return null;

    // Readline-style editing, like the composer.
    if (ev.key === "home" || (ev.key === "char" && ev.ctrl && ev.text === "a")) {
      state.cursor = 0;
      return null;
    }
    if (ev.key === "end" || (ev.key === "char" && ev.ctrl && ev.text === "e")) {
      state.cursor = state.buffer.length;
      return null;
    }
    if (ev.key === "char" && ev.ctrl && !ev.alt && (ev.text === "u" || ev.text === "w")) {
      const from = ev.text === "u" ? 0 : previousWordOffset(state.buffer, state.cursor);
      state.buffer = state.buffer.slice(0, from) + state.buffer.slice(state.cursor);
      state.cursor = from;
      return null;
    }

    if (ev.key === "escape") {
      return "cancel";
    }

    if (ev.key === "enter") {
      return state.buffer;
    }

    if (ev.key === "backspace") {
      if (state.cursor > 0) {
        const prev = getPreviousGraphemeOffset(state.buffer, state.cursor);
        state.buffer = state.buffer.slice(0, prev) + state.buffer.slice(state.cursor);
        state.cursor = prev;
      }
      return null;
    }

    if (ev.key === "delete") {
      if (state.cursor < state.buffer.length) {
        const next = getNextGraphemeOffset(state.buffer, state.cursor);
        state.buffer = state.buffer.slice(0, state.cursor) + state.buffer.slice(next);
      }
      return null;
    }

    if (ev.key === "left") {
      if (state.cursor > 0) {
        state.cursor = getPreviousGraphemeOffset(state.buffer, state.cursor);
      }
      return null;
    }

    if (ev.key === "right") {
      if (state.cursor < state.buffer.length) {
        state.cursor = getNextGraphemeOffset(state.buffer, state.cursor);
      }
      return null;
    }

    if (ev.key === "char" && !ev.ctrl && !ev.alt && ev.text) {
      const text = sanitizeModalText(ev.text);
      state.buffer = state.buffer.slice(0, state.cursor) + text + state.buffer.slice(state.cursor);
      state.cursor += text.length;
      state.error = undefined;
      return null;
    }

    return null;
  },
};
