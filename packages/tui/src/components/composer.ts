import type { InputEvent, Line } from "../renderer/interface.js";
import type { Component, RenderCtx } from "./types.js";
import { getNextGraphemeOffset, getPreviousGraphemeOffset, stringWidth } from "./utils.js";

export interface ComposerState {
  buffer: string;
  cursor: number;
  history: string[];
  historyIndex: number;
  placeholder?: string | undefined;
  promptSymbol?: string | undefined;
  maxVisibleLines?: number | undefined;
  scrollOffset?: number | undefined;
}

export interface VisualLine {
  text: string;
  startOffset: number;
  endOffset: number;
  isFirstVisualInLogical: boolean;
  logicalLineIndex: number;
}

export function createComposerState(placeholder = "Ask Rylow or type /help..."): ComposerState {
  return {
    buffer: "",
    cursor: 0,
    history: [],
    historyIndex: -1,
    placeholder,
    promptSymbol: "> ",
    maxVisibleLines: 6,
    scrollOffset: 0,
  };
}

/**
 * Splits logical lines into visual lines wrapped at maxWidth.
 */
export function splitIntoVisualLines(
  buffer: string,
  innerWidth: number,
  firstPrefixWidth: number,
  contPrefixWidth: number,
): VisualLine[] {
  const logicalLines = buffer.split("\n");
  const visualLines: VisualLine[] = [];
  let currentBufferOffset = 0;

  for (let lIdx = 0; lIdx < logicalLines.length; lIdx++) {
    const rawLine = logicalLines[lIdx] ?? "";
    const logicalStart = currentBufferOffset;
    const isFirstLogical = lIdx === 0;

    if (rawLine.length === 0) {
      visualLines.push({
        text: "",
        startOffset: logicalStart,
        endOffset: logicalStart,
        isFirstVisualInLogical: true,
        logicalLineIndex: lIdx,
      });
      currentBufferOffset += 1; // for the newline
      continue;
    }

    let lineOffset = 0;
    let visualInLogical = 0;

    while (lineOffset < rawLine.length) {
      const isFirstVisual = isFirstLogical && visualInLogical === 0;
      const maxAllowed = Math.max(
        5,
        innerWidth - (isFirstVisual ? firstPrefixWidth : contPrefixWidth),
      );

      let curEnd = lineOffset;
      let curWidth = 0;
      let lastBreak = -1;

      while (curEnd < rawLine.length) {
        const nextEnd = getNextGraphemeOffset(rawLine, curEnd);
        const grapheme = rawLine.slice(curEnd, nextEnd);
        const gWidth = stringWidth(grapheme);

        if (curWidth + gWidth > maxAllowed && curEnd > lineOffset) {
          break;
        }

        curWidth += gWidth;
        curEnd = nextEnd;

        if (grapheme === " " || grapheme === "\t" || grapheme === "-" || grapheme === "/") {
          lastBreak = curEnd;
        }
      }

      // If we broke mid-word and had a clean word break, wrap at word
      let sliceEnd = curEnd;
      if (curEnd < rawLine.length && lastBreak > lineOffset && curWidth > maxAllowed / 2) {
        sliceEnd = lastBreak;
      }

      const visualText = rawLine.slice(lineOffset, sliceEnd);
      visualLines.push({
        text: visualText,
        startOffset: logicalStart + lineOffset,
        endOffset: logicalStart + sliceEnd,
        isFirstVisualInLogical: visualInLogical === 0,
        logicalLineIndex: lIdx,
      });

      lineOffset = sliceEnd;
      visualInLogical++;
    }

    currentBufferOffset += rawLine.length + 1; // +1 for the '\n'
  }

  if (visualLines.length === 0) {
    visualLines.push({
      text: "",
      startOffset: 0,
      endOffset: 0,
      isFirstVisualInLogical: true,
      logicalLineIndex: 0,
    });
  }

  return visualLines;
}

/**
 * Maps state.cursor to visual row and column within visualLines.
 */
export function getCursorVisualPosition(
  visualLines: VisualLine[],
  cursor: number,
): { visualRow: number; visualCol: number } {
  if (visualLines.length === 0) {
    return { visualRow: 0, visualCol: 0 };
  }

  for (let i = 0; i < visualLines.length; i++) {
    const v = visualLines[i];
    if (!v) continue;
    const isLast = i === visualLines.length - 1;
    const nextLine = visualLines[i + 1];
    const hasNewlineAfter = nextLine ? nextLine.startOffset > v.endOffset : true;

    if (
      cursor >= v.startOffset &&
      (cursor < v.endOffset || (cursor === v.endOffset && hasNewlineAfter) || isLast)
    ) {
      const offsetInLine = Math.min(Math.max(0, cursor - v.startOffset), v.text.length);
      const textBefore = v.text.slice(0, offsetInLine);
      return { visualRow: i, visualCol: stringWidth(textBefore) };
    }
  }

  const last = visualLines[visualLines.length - 1];
  return {
    visualRow: visualLines.length - 1,
    visualCol: last ? stringWidth(last.text) : 0,
  };
}

/**
 * Finds buffer offset for a given visual row and target column.
 */
export function getOffsetFromVisualPosition(
  visualLines: VisualLine[],
  targetRow: number,
  targetCol: number,
): number {
  const row = Math.max(0, Math.min(targetRow, visualLines.length - 1));
  const v = visualLines[row];
  if (!v || v.text.length === 0) {
    return v?.startOffset ?? 0;
  }

  let curOffset = 0;
  let curCol = 0;

  while (curOffset < v.text.length) {
    const nextOffset = getNextGraphemeOffset(v.text, curOffset);
    const grapheme = v.text.slice(curOffset, nextOffset);
    const gWidth = stringWidth(grapheme);

    if (curCol + gWidth > targetCol) {
      if (Math.abs(curCol - targetCol) <= Math.abs(curCol + gWidth - targetCol)) {
        return v.startOffset + curOffset;
      }
      return v.startOffset + nextOffset;
    }

    curCol += gWidth;
    curOffset = nextOffset;
  }

  return v.endOffset;
}

/**
 * Computes hardware terminal cursor position relative to composer top-left.
 */
export function getComposerCursorPosition(
  state: ComposerState,
  ctx?: RenderCtx,
): { row: number; col: number } | null {
  const symbol = state.promptSymbol || "> ";
  const width = Math.max(ctx?.width || 80, 20);
  const boxWidth = Math.min(width, 100);
  const innerWidth = Math.max(10, boxWidth - 4);
  const prefixWidth = stringWidth(symbol);
  const contPrefixWidth = 2;

  if (ctx?.density === "compact") {
    if (!state.buffer) {
      return { row: 0, col: prefixWidth };
    }
    const visualLines = splitIntoVisualLines(
      state.buffer,
      innerWidth,
      prefixWidth,
      contPrefixWidth,
    );
    const { visualRow, visualCol } = getCursorVisualPosition(visualLines, state.cursor);
    const prefixW = visualRow === 0 ? prefixWidth : contPrefixWidth;
    return { row: visualRow, col: prefixW + visualCol };
  }

  // Bordered Box
  if (!state.buffer) {
    return { row: 1, col: 2 + prefixWidth };
  }

  const visualLines = splitIntoVisualLines(state.buffer, innerWidth, prefixWidth, contPrefixWidth);
  const { visualRow, visualCol } = getCursorVisualPosition(visualLines, state.cursor);
  const scrollOffset = state.scrollOffset ?? 0;

  const rowInBox = 1 + (visualRow - scrollOffset);
  const prefixW = visualRow === 0 ? prefixWidth : contPrefixWidth;
  const colInBox = 2 + prefixW + visualCol;

  return { row: rowInBox, col: colInBox };
}

export const composerComponent: Component<ComposerState> = {
  id: "composer",
  render(state: ComposerState, ctx?: RenderCtx): Line[] {
    const symbol = state.promptSymbol || "> ";
    const width = Math.max(ctx?.width || 80, 20);
    const boxWidth = Math.min(width, 100);
    const innerWidth = Math.max(10, boxWidth - 4); // 2 borders + 2 paddings
    const isAscii = ctx?.caps?.unicode === "ascii";
    const isTTY = ctx?.caps?.isTTY ?? false;

    const cornerTL = isAscii ? "+" : "╭";
    const cornerTR = isAscii ? "+" : "╮";
    const cornerBL = isAscii ? "+" : "╰";
    const cornerBR = isAscii ? "+" : "╯";
    const borderH = isAscii ? "-" : "─";
    const borderV = isAscii ? "|" : "│";
    const cursorIndicator = isAscii ? "_" : "▏";

    const prefixWidth = stringWidth(symbol);
    const contPrefixWidth = 2;

    if (ctx?.density === "compact") {
      if (!state.buffer) {
        return [
          [
            { text: symbol, style: "prompt.symbol" },
            ...(!isTTY ? [{ text: cursorIndicator, style: "prompt.cursor" }] : []),
            { text: state.placeholder || "", style: "prompt.placeholder" },
          ],
        ];
      }

      const visualLines = splitIntoVisualLines(
        state.buffer,
        innerWidth,
        prefixWidth,
        contPrefixWidth,
      );
      const { visualRow } = getCursorVisualPosition(visualLines, state.cursor);
      const result: Line[] = [];

      for (let i = 0; i < visualLines.length; i++) {
        const v = visualLines[i];
        if (!v) continue;
        const prefix = i === 0 ? symbol : "  ";
        const isCursorLine = i === visualRow;

        if (isCursorLine && !isTTY) {
          const offset = Math.min(Math.max(0, state.cursor - v.startOffset), v.text.length);
          const nextOffset = getNextGraphemeOffset(v.text, offset);
          const before = v.text.slice(0, offset);
          const hasChar = offset < v.text.length;
          const cursorChar = hasChar ? v.text.slice(offset, nextOffset) : cursorIndicator;
          const after = hasChar ? v.text.slice(nextOffset) : "";

          result.push([
            { text: prefix, style: "prompt.symbol" },
            { text: before, style: "prompt.text" },
            { text: cursorChar, style: "prompt.cursor" },
            { text: after, style: "prompt.text" },
          ]);
        } else {
          result.push([
            { text: prefix, style: "prompt.symbol" },
            { text: v.text, style: "prompt.text" },
          ]);
        }
      }
      return result;
    }

    // Bordered Box rendering
    const visualLines = splitIntoVisualLines(
      state.buffer,
      innerWidth,
      prefixWidth,
      contPrefixWidth,
    );
    const { visualRow } = getCursorVisualPosition(visualLines, state.cursor);
    const maxVisible = state.maxVisibleLines ?? 6;

    // Maintain scroll offset so cursor is visible
    let scrollOffset = state.scrollOffset ?? 0;
    if (visualRow < scrollOffset) {
      scrollOffset = visualRow;
    } else if (visualRow >= scrollOffset + maxVisible) {
      scrollOffset = visualRow - maxVisible + 1;
    }
    scrollOffset = Math.max(
      0,
      Math.min(scrollOffset, Math.max(0, visualLines.length - maxVisible)),
    );
    state.scrollOffset = scrollOffset;

    const visibleLines = visualLines.slice(scrollOffset, scrollOffset + maxVisible);

    // Render top border with scroll indicator if scrolled down
    let topBarText: string;
    if (scrollOffset > 0) {
      const tag = " ▲ more above ";
      const leftDash = borderH.repeat(2);
      const rightDash = borderH.repeat(Math.max(0, boxWidth - 2 - 2 - stringWidth(tag)));
      topBarText = `${leftDash}${tag}${rightDash}`;
    } else {
      topBarText = borderH.repeat(boxWidth - 2);
    }

    const result: Line[] = [
      [
        { text: cornerTL, style: "border" },
        { text: topBarText, style: "border" },
        { text: cornerTR, style: "border" },
      ],
    ];

    if (!state.buffer) {
      const promptContentWidth =
        prefixWidth + stringWidth(cursorIndicator) + stringWidth(state.placeholder || "");
      const padding = " ".repeat(Math.max(0, innerWidth - promptContentWidth));
      result.push([
        { text: `${borderV} `, style: "border" },
        { text: symbol, style: "prompt.symbol" },
        { text: cursorIndicator, style: "prompt.cursor" },
        { text: state.placeholder || "", style: "prompt.placeholder" },
        { text: padding },
        { text: ` ${borderV}`, style: "border" },
      ]);
    } else {
      for (let r = 0; r < visibleLines.length; r++) {
        const v = visibleLines[r];
        if (!v) continue;
        const actualRow = scrollOffset + r;
        const prefix = actualRow === 0 ? symbol : "  ";
        const curPrefixWidth = actualRow === 0 ? prefixWidth : contPrefixWidth;
        const isCursorLine = actualRow === visualRow;

        if (isCursorLine) {
          const offset = Math.min(Math.max(0, state.cursor - v.startOffset), v.text.length);
          const before = v.text.slice(0, offset);
          const hasChar = offset < v.text.length;
          const cursorChar = hasChar ? v.text.charAt(offset) : cursorIndicator;
          const after = hasChar ? v.text.slice(offset + 1) : "";

          const usedWidth =
            curPrefixWidth + stringWidth(before) + stringWidth(cursorChar) + stringWidth(after);
          const padding = " ".repeat(Math.max(0, innerWidth - usedWidth));

          result.push([
            { text: `${borderV} `, style: "border" },
            { text: prefix, style: "prompt.symbol" },
            { text: before, style: "prompt.text" },
            { text: cursorChar, style: "prompt.cursor" },
            { text: after, style: "prompt.text" },
            { text: padding },
            { text: ` ${borderV}`, style: "border" },
          ]);
        } else {
          const usedWidth = curPrefixWidth + stringWidth(v.text);
          const padding = " ".repeat(Math.max(0, innerWidth - usedWidth));

          result.push([
            { text: `${borderV} `, style: "border" },
            { text: prefix, style: "prompt.symbol" },
            { text: v.text, style: "prompt.text" },
            { text: padding },
            { text: ` ${borderV}`, style: "border" },
          ]);
        }
      }
    }

    // Render bottom border with scroll indicator if more lines below
    let bottomBarText: string;
    if (scrollOffset + maxVisible < visualLines.length) {
      const tag = " ▼ more below ";
      const leftDash = borderH.repeat(2);
      const rightDash = borderH.repeat(Math.max(0, boxWidth - 2 - 2 - stringWidth(tag)));
      bottomBarText = `${leftDash}${tag}${rightDash}`;
    } else {
      bottomBarText = borderH.repeat(boxWidth - 2);
    }

    result.push([
      { text: cornerBL, style: "border" },
      { text: bottomBarText, style: "border" },
      { text: cornerBR, style: "border" },
    ]);

    return result;
  },

  handleInput(ev: InputEvent, state: ComposerState, ctx?: RenderCtx): string | null {
    const symbol = state.promptSymbol || "> ";
    const width = Math.max(ctx?.width || 80, 20);
    const boxWidth = Math.min(width, 100);
    const innerWidth = Math.max(10, boxWidth - 4);
    const prefixWidth = stringWidth(symbol);
    const contPrefixWidth = 2;

    if (ev.type === "paste") {
      const normalized = ev.text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      state.buffer =
        state.buffer.slice(0, state.cursor) + normalized + state.buffer.slice(state.cursor);
      state.cursor += normalized.length;
      state.historyIndex = -1;
      return null;
    }

    if (ev.type !== "key" || ev.kind === "release") return null;

    if (ev.key === "enter") {
      if (ev.shift || ev.alt) {
        // Shift+Enter or Alt+Enter: newline
        state.buffer = `${state.buffer.slice(0, state.cursor)}\n${state.buffer.slice(state.cursor)}`;
        state.cursor++;
        state.historyIndex = -1;
        return null;
      }

      // On plain enter, if the character before the cursor is '\', replace it with '\n' and don't submit
      if (state.cursor > 0 && state.buffer[state.cursor - 1] === "\\") {
        state.buffer = `${state.buffer.slice(0, state.cursor - 1)}\n${state.buffer.slice(state.cursor)}`;
        state.historyIndex = -1;
        return null;
      }

      const submitted = state.buffer;
      if (submitted.trim()) {
        state.history.push(submitted);
      }
      state.buffer = "";
      state.cursor = 0;
      state.historyIndex = -1;
      state.scrollOffset = 0;
      return submitted;
    }

    if (ev.key === "backspace") {
      if (state.cursor > 0) {
        const prevOffset = getPreviousGraphemeOffset(state.buffer, state.cursor);
        state.buffer = state.buffer.slice(0, prevOffset) + state.buffer.slice(state.cursor);
        state.cursor = prevOffset;
        state.historyIndex = -1;
      }
      return null;
    }

    if (ev.key === "delete") {
      if (state.cursor < state.buffer.length) {
        const nextOffset = getNextGraphemeOffset(state.buffer, state.cursor);
        state.buffer = state.buffer.slice(0, state.cursor) + state.buffer.slice(nextOffset);
        state.historyIndex = -1;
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

    if (ev.key === "home") {
      const visualLines = splitIntoVisualLines(
        state.buffer,
        innerWidth,
        prefixWidth,
        contPrefixWidth,
      );
      const { visualRow } = getCursorVisualPosition(visualLines, state.cursor);
      const v = visualLines[visualRow];
      state.cursor = v ? v.startOffset : 0;
      return null;
    }

    if (ev.key === "end") {
      const visualLines = splitIntoVisualLines(
        state.buffer,
        innerWidth,
        prefixWidth,
        contPrefixWidth,
      );
      const { visualRow } = getCursorVisualPosition(visualLines, state.cursor);
      const v = visualLines[visualRow];
      state.cursor = v ? v.endOffset : state.buffer.length;
      return null;
    }

    // Ctrl shortcuts
    if (ev.key === "char" && ev.ctrl) {
      if (ev.text === "a") {
        state.cursor = 0;
        return null;
      }
      if (ev.text === "e") {
        state.cursor = state.buffer.length;
        return null;
      }
      if (ev.text === "u") {
        const visualLines = splitIntoVisualLines(
          state.buffer,
          innerWidth,
          prefixWidth,
          contPrefixWidth,
        );
        const { visualRow } = getCursorVisualPosition(visualLines, state.cursor);
        const v = visualLines[visualRow];
        const lineStart = v ? v.startOffset : 0;
        state.buffer = state.buffer.slice(0, lineStart) + state.buffer.slice(state.cursor);
        state.cursor = lineStart;
        state.historyIndex = -1;
        return null;
      }
      if (ev.text === "k") {
        const visualLines = splitIntoVisualLines(
          state.buffer,
          innerWidth,
          prefixWidth,
          contPrefixWidth,
        );
        const { visualRow } = getCursorVisualPosition(visualLines, state.cursor);
        const v = visualLines[visualRow];
        const lineEnd = v ? v.endOffset : state.buffer.length;
        state.buffer = state.buffer.slice(0, state.cursor) + state.buffer.slice(lineEnd);
        state.historyIndex = -1;
        return null;
      }
      if (ev.text === "d") {
        // Ctrl+D deletes char under cursor if buffer not empty
        if (state.cursor < state.buffer.length) {
          const nextOffset = getNextGraphemeOffset(state.buffer, state.cursor);
          state.buffer = state.buffer.slice(0, state.cursor) + state.buffer.slice(nextOffset);
          state.historyIndex = -1;
        }
        return null;
      }
    }

    // Arrow Up: navigate visual line up, or history if at first line
    if (ev.key === "up") {
      const visualLines = splitIntoVisualLines(
        state.buffer,
        innerWidth,
        prefixWidth,
        contPrefixWidth,
      );
      const { visualRow, visualCol } = getCursorVisualPosition(visualLines, state.cursor);

      if (visualRow > 0) {
        state.cursor = getOffsetFromVisualPosition(visualLines, visualRow - 1, visualCol);
        return null;
      }

      // History navigation
      if (state.history.length > 0) {
        if (state.historyIndex === -1) {
          state.historyIndex = state.history.length - 1;
        } else if (state.historyIndex > 0) {
          state.historyIndex--;
        }
        state.buffer = state.history[state.historyIndex] ?? "";
        state.cursor = state.buffer.length;
        state.scrollOffset = 0;
      }
      return null;
    }

    // Arrow Down: navigate visual line down, or history if at last line
    if (ev.key === "down") {
      const visualLines = splitIntoVisualLines(
        state.buffer,
        innerWidth,
        prefixWidth,
        contPrefixWidth,
      );
      const { visualRow, visualCol } = getCursorVisualPosition(visualLines, state.cursor);

      if (visualRow < visualLines.length - 1) {
        state.cursor = getOffsetFromVisualPosition(visualLines, visualRow + 1, visualCol);
        return null;
      }

      // History navigation
      if (state.historyIndex !== -1) {
        if (state.historyIndex < state.history.length - 1) {
          state.historyIndex++;
          state.buffer = state.history[state.historyIndex] ?? "";
        } else {
          state.historyIndex = -1;
          state.buffer = "";
        }
        state.cursor = state.buffer.length;
        state.scrollOffset = 0;
      }
      return null;
    }

    if (ev.text && !ev.ctrl && !ev.alt) {
      state.buffer =
        state.buffer.slice(0, state.cursor) + ev.text + state.buffer.slice(state.cursor);
      state.cursor += ev.text.length;
      state.historyIndex = -1;
    }

    return null;
  },
};
