import type { InputEvent, Line } from "../renderer/interface.js";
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
  const widthOf = (from: number, to: number) =>
    graphemes.slice(from, to).reduce((w, g) => w + graphemeWidth(g), 0);

  let viewStart = Math.min(state.viewStart ?? 0, cursorIndex);
  // Keep one cell after the cursor inside the window.
  while (viewStart < cursorIndex && widthOf(viewStart, cursorIndex) > windowWidth - 1) viewStart++;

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
      const clean = ev.text.replace(/[\r\n]/g, "");
      state.buffer = state.buffer.slice(0, state.cursor) + clean + state.buffer.slice(state.cursor);
      state.cursor += clean.length;
      return null;
    }

    if (ev.type !== "key" || ev.kind === "release") return null;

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
      state.buffer =
        state.buffer.slice(0, state.cursor) + ev.text + state.buffer.slice(state.cursor);
      state.cursor += ev.text.length;
      return null;
    }

    return null;
  },
};
