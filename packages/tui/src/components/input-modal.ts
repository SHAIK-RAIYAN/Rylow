import type { InputEvent, Line } from "../renderer/interface.js";
import type { Component, RenderCtx } from "./types.js";
import {
  getGraphemes,
  getNextGraphemeOffset,
  getPreviousGraphemeOffset,
  stringWidth,
  truncateLine,
} from "./utils.js";

export interface InputModalState {
  title: string;
  buffer: string;
  cursor: number;
  placeholder?: string | undefined;
  masked?: boolean | undefined;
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

export interface InputModalView {
  boxWidth: number;
  innerWidth: number;
  viewStart: number;
  beforeText: string;
  afterText: string;
  hasLeftEllipsis: boolean;
  hasRightEllipsis: boolean;
  cursorCol: number;
}

export function getInputModalView(state: InputModalState, ctx?: RenderCtx): InputModalView {
  const width = ctx?.width || 80;
  const boxWidth = Math.min(Math.max(10, width - 1), 100);
  const innerWidth = Math.max(6, boxWidth - 4);

  const graphemes = getGraphemes(state.buffer);
  const graphemeCount = graphemes.length;

  let cursorGraphemeIdx = 0;
  let charCount = 0;
  for (let i = 0; i < graphemeCount; i++) {
    if (charCount >= state.cursor) {
      cursorGraphemeIdx = i;
      break;
    }
    charCount += graphemes[i]?.length ?? 1;
    if (charCount >= state.cursor) {
      cursorGraphemeIdx = i + 1;
      break;
    }
  }
  if (state.cursor >= state.buffer.length) {
    cursorGraphemeIdx = graphemeCount;
  }

  const displayGraphemes = state.masked
    ? Array.from({ length: graphemeCount }, () => "•")
    : graphemes;

  // Walk backwards from cursorGraphemeIdx to find how much beforeText fits
  let viewStart = cursorGraphemeIdx;
  let beforeCols = 0;
  while (viewStart > 0) {
    const prevG = displayGraphemes[viewStart - 1] ?? "";
    const prevW = stringWidth(prevG);
    const leftEllipsisW = viewStart - 1 > 0 ? 1 : 0;
    const rightEllipsisW = cursorGraphemeIdx < displayGraphemes.length ? 1 : 0;
    if (beforeCols + prevW + leftEllipsisW + rightEllipsisW + 2 + 1 > innerWidth) {
      break;
    }
    beforeCols += prevW;
    viewStart--;
  }

  const hasLeftEllipsis = viewStart > 0;

  // Walk forward from cursorGraphemeIdx to find how much afterText fits
  let viewEnd = cursorGraphemeIdx;
  let afterCols = 0;
  while (viewEnd < displayGraphemes.length) {
    const nextG = displayGraphemes[viewEnd] ?? "";
    const nextW = stringWidth(nextG);
    const rightEllipsisW = viewEnd + 1 < displayGraphemes.length ? 1 : 0;
    const total =
      2 + (hasLeftEllipsis ? 1 : 0) + beforeCols + 1 + afterCols + nextW + rightEllipsisW;
    if (total > innerWidth) {
      break;
    }
    afterCols += nextW;
    viewEnd++;
  }

  const hasRightEllipsis = viewEnd < displayGraphemes.length;
  const beforeText = displayGraphemes.slice(viewStart, cursorGraphemeIdx).join("");
  const afterText = displayGraphemes.slice(cursorGraphemeIdx, viewEnd).join("");

  state.viewStart = viewStart;

  // cursorCol: border "│ " (2) + prefix "> " (2) + left ellipsis (0 or 1) + beforeText
  const cursorCol = 2 + 2 + (hasLeftEllipsis ? 1 : 0) + stringWidth(beforeText);

  return {
    boxWidth,
    innerWidth,
    viewStart,
    beforeText,
    afterText,
    hasLeftEllipsis,
    hasRightEllipsis,
    cursorCol,
  };
}

export function getInputModalCursorCol(state: InputModalState, ctx?: RenderCtx): number {
  return getInputModalView(state, ctx).cursorCol;
}

export const inputModalComponent: Component<InputModalState> = {
  id: "input-modal",
  render(state: InputModalState, ctx?: RenderCtx): Line[] {
    const view = getInputModalView(state, ctx);
    const { boxWidth, innerWidth, beforeText, afterText, hasLeftEllipsis, hasRightEllipsis } = view;
    const isAscii = ctx?.caps?.unicode === "ascii";

    const cornerTL = isAscii ? "+" : "╭";
    const cornerTR = isAscii ? "+" : "╮";
    const cornerBL = isAscii ? "+" : "╰";
    const cornerBR = isAscii ? "+" : "╯";
    const borderH = isAscii ? "-" : "─";
    const borderV = isAscii ? "|" : "│";
    const cursorChar = isAscii ? "_" : "▏";

    // Top border with title: ╭─ [Title] ────────╮
    const maxTitleLen = Math.max(0, boxWidth - 8);
    const safeTitle =
      stringWidth(state.title) > maxTitleLen ? truncateLine(state.title, maxTitleLen) : state.title;
    const titleTag = ` [${safeTitle}] `;
    const leftDashes = borderH.repeat(2);
    const rightDashes = borderH.repeat(
      Math.max(0, boxWidth - 2 - stringWidth(leftDashes) - stringWidth(titleTag)),
    );
    const topBar = `${leftDashes}${titleTag}${rightDashes}`;

    const result: Line[] = [
      [
        { text: cornerTL, style: "border" },
        { text: topBar, style: "prompt.symbol" },
        { text: cornerTR, style: "border" },
      ],
    ];

    // Content row: │ > masked/text ▏ │
    const prefix = "> ";
    const prefixWidth = stringWidth(prefix);

    if (!state.buffer) {
      const maxPlaceholderWidth = Math.max(0, innerWidth - prefixWidth - stringWidth(cursorChar));
      const safePlaceholder =
        stringWidth(state.placeholder || "") > maxPlaceholderWidth
          ? truncateLine(state.placeholder || "", maxPlaceholderWidth)
          : state.placeholder || "";
      const promptContentWidth =
        prefixWidth + stringWidth(cursorChar) + stringWidth(safePlaceholder);
      const padding = " ".repeat(Math.max(0, innerWidth - promptContentWidth));
      result.push([
        { text: `${borderV} `, style: "border" },
        { text: prefix, style: "prompt.symbol" },
        { text: cursorChar, style: "prompt.cursor" },
        { text: safePlaceholder, style: "prompt.placeholder" },
        { text: padding },
        { text: ` ${borderV}`, style: "border" },
      ]);
    } else {
      const leftEllipsis = hasLeftEllipsis ? "…" : "";
      const rightEllipsis = hasRightEllipsis ? "…" : "";
      const usedWidth =
        prefixWidth +
        stringWidth(leftEllipsis) +
        stringWidth(beforeText) +
        stringWidth(cursorChar) +
        stringWidth(afterText) +
        stringWidth(rightEllipsis);
      const padding = " ".repeat(Math.max(0, innerWidth - usedWidth));

      result.push([
        { text: `${borderV} `, style: "border" },
        { text: prefix, style: "prompt.symbol" },
        hasLeftEllipsis ? { text: leftEllipsis, style: "text.subtle" } : { text: "" },
        { text: beforeText, style: "prompt.text" },
        { text: cursorChar, style: "prompt.cursor" },
        { text: afterText, style: "prompt.text" },
        hasRightEllipsis ? { text: rightEllipsis, style: "text.subtle" } : { text: "" },
        { text: padding },
        { text: ` ${borderV}`, style: "border" },
      ]);
    }

    // Hint row: │ Press Enter to confirm · Esc to cancel │
    const rawHint = "Press Enter to confirm · Esc to cancel";
    const safeHint =
      stringWidth(rawHint) > innerWidth ? truncateLine(rawHint, innerWidth) : rawHint;
    const hintPadding = " ".repeat(Math.max(0, innerWidth - stringWidth(safeHint)));
    result.push([
      { text: `${borderV} `, style: "border" },
      { text: safeHint, style: "text.subtle" },
      { text: hintPadding },
      { text: ` ${borderV}`, style: "border" },
    ]);

    // Bottom border: ╰────────────╯
    const bottomBar = borderH.repeat(Math.max(0, boxWidth - 2));
    result.push([
      { text: cornerBL, style: "border" },
      { text: bottomBar, style: "border" },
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
