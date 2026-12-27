import type { InputEvent, Line } from "../renderer/interface.js";
import type { Component, RenderCtx } from "./types.js";
import {
  composerBoxWidthFor,
  getGraphemes,
  getNextGraphemeOffset,
  getPreviousGraphemeOffset,
  lineWidth,
  stringWidth,
  TAB_WIDTH,
  truncateLine,
} from "./utils.js";

export interface ComposerState {
  buffer: string;
  cursor: number;
  history: string[];
  historyIndex: number;
  placeholder?: string | undefined;
  promptSymbol?: string | undefined;
  maxVisibleLines?: number | undefined;
  /** First visible row; kept up to date by `handleInput`, never by `render`. */
  scrollOffset?: number | undefined;
  /** The text being typed when the user pressed Up into history; Down past the newest entry brings it back. */
  draft?: string | undefined;
  /** Large pastes collapsed to a chip in `buffer`: chip text -> the real text (restored on submit). */
  pastes?: Record<string, string> | undefined;
  /** A turn is running: the composer is dimmed and says Enter queues the prompt. */
  running?: boolean | undefined;
}

/** Pastes of more than this many lines collapse to a `[Pasted N lines]` chip. */
export const PASTE_COLLAPSE_LINES = 10;

/** A paste longer than this many characters collapses too, even on one line. */
export const PASTE_COLLAPSE_CHARS = 2000;

const PASTE_CHIP_RE = /\[Pasted \d+ (?:lines?|chars)(?: #\d+)?\]/g;

/**
 * The text a submit sends: every paste chip still in the buffer is replaced by
 * the text it stands for. A chip the user edited into something else is plain
 * text and stays as typed.
 */
export function expandPastes(state: Pick<ComposerState, "buffer" | "pastes">): string {
  const pastes = state.pastes;
  if (!pastes) return state.buffer;
  return state.buffer.replace(PASTE_CHIP_RE, (chip) => pastes[chip] ?? chip);
}

function collapsePaste(state: ComposerState, text: string): string {
  const lines = text.split("\n").length;
  const pastes = state.pastes ?? {};
  // One very long line has no line count worth showing: say how long it is.
  const base =
    lines === 1
      ? `[Pasted ${text.length} chars`
      : `[Pasted ${lines} ${lines === 1 ? "line" : "lines"}`;
  let chip = `${base}]`;
  for (let n = 2; chip in pastes && state.buffer.includes(chip); n++) chip = `${base} #${n}]`;
  state.pastes = { ...pastes, [chip]: text };
  return chip;
}

export interface VisualLine {
  text: string;
  startOffset: number;
  endOffset: number;
  isFirstVisualInLogical: boolean;
  logicalLineIndex: number;
}

export function createComposerState(
  placeholder = "Ask anything, or / for commands",
): ComposerState {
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

interface LayoutKey {
  buffer: string;
  innerWidth: number;
  firstPrefixWidth: number;
  contPrefixWidth: number;
}

/** The last layout: one keystroke asks for the same layout several times (render, cursor, scroll). */
let lastLayout: { key: LayoutKey; lines: VisualLine[] } | undefined;

/**
 * Splits logical lines into visual lines wrapped at maxWidth. Each logical
 * line is cut into graphemes once and walked once, so a long line costs
 * O(length), not O(length squared). The result is shared between calls with
 * the same arguments: treat it as read-only.
 */
export function splitIntoVisualLines(
  buffer: string,
  innerWidth: number,
  firstPrefixWidth: number,
  contPrefixWidth: number,
): VisualLine[] {
  const hit = lastLayout;
  if (
    hit &&
    hit.key.buffer === buffer &&
    hit.key.innerWidth === innerWidth &&
    hit.key.firstPrefixWidth === firstPrefixWidth &&
    hit.key.contPrefixWidth === contPrefixWidth
  ) {
    return hit.lines;
  }
  const lines = layoutLines(buffer, innerWidth, firstPrefixWidth, contPrefixWidth);
  lastLayout = { key: { buffer, innerWidth, firstPrefixWidth, contPrefixWidth }, lines };
  return lines;
}

function layoutLines(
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

    // Segment the line once: ends[i] is the UTF-16 offset after grapheme i.
    const graphemes = getGraphemes(rawLine);
    const widths = graphemes.map((g) => stringWidth(g));
    const ends: number[] = [];
    let acc = 0;
    for (const g of graphemes) {
      acc += g.length;
      ends.push(acc);
    }

    let gi = 0; // first grapheme of the current visual line
    let visualInLogical = 0;

    while (gi < graphemes.length) {
      const isFirstVisual = isFirstLogical && visualInLogical === 0;
      const maxAllowed = Math.max(
        5,
        innerWidth - (isFirstVisual ? firstPrefixWidth : contPrefixWidth),
      );

      let cur = gi; // exclusive end grapheme
      let curWidth = 0;
      let lastBreak = -1; // grapheme index after the last break opportunity

      while (cur < graphemes.length) {
        const gWidth = widths[cur] ?? 0;
        if (curWidth + gWidth > maxAllowed && cur > gi) break;
        curWidth += gWidth;
        cur++;
        const g = graphemes[cur - 1];
        if (g === " " || g === "\t" || g === "-" || g === "/") lastBreak = cur;
      }

      // If we broke mid-word and had a clean word break, wrap at word
      let sliceEnd = cur;
      if (cur < graphemes.length && lastBreak > gi && curWidth > maxAllowed / 2) {
        sliceEnd = lastBreak;
      }

      const startChar = gi === 0 ? 0 : (ends[gi - 1] ?? 0);
      const endChar = ends[sliceEnd - 1] ?? rawLine.length;
      visualLines.push({
        text: rawLine.slice(startChar, endChar),
        startOffset: logicalStart + startChar,
        endOffset: logicalStart + endChar,
        isFirstVisualInLogical: visualInLogical === 0,
        logicalLineIndex: lIdx,
      });

      gi = sliceEnd;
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
 * The first visible row that keeps the cursor on screen, starting from the
 * offset the handler last stored. Pure: the same inputs always give the same row.
 */
export function effectiveScroll(
  stored: number,
  cursorRow: number,
  totalRows: number,
  maxVisible: number,
): number {
  let offset = stored;
  if (cursorRow < offset) offset = cursorRow;
  else if (cursorRow >= offset + maxVisible) offset = cursorRow - maxVisible + 1;
  return Math.max(0, Math.min(offset, Math.max(0, totalRows - maxVisible)));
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
  const boxWidth = composerBoxWidthFor(width);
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
  const scrollOffset = effectiveScroll(
    state.scrollOffset ?? 0,
    visualRow,
    visualLines.length,
    state.maxVisibleLines ?? 6,
  );

  const rowInBox = 1 + (visualRow - scrollOffset);
  const prefixW = visualRow === 0 ? prefixWidth : contPrefixWidth;
  const colInBox = 2 + prefixW + visualCol;

  return { row: rowInBox, col: colInBox };
}

const WORD_CHAR = /[\p{L}\p{N}_]/u;

const isWordAt = (text: string, offset: number): boolean =>
  WORD_CHAR.test(text.slice(offset, offset + 1));

/** Start of the line (after the previous newline) that holds `cursor`. */
export function lineStartOf(buffer: string, cursor: number): number {
  return cursor <= 0 ? 0 : buffer.lastIndexOf("\n", cursor - 1) + 1;
}

/** End of the line (before the next newline) that holds `cursor`. */
export function lineEndOf(buffer: string, cursor: number): number {
  const nl = buffer.indexOf("\n", cursor);
  return nl === -1 ? buffer.length : nl;
}

/** Offset of the start of the word before `cursor` (skipping non-word characters first). */
export function previousWordOffset(buffer: string, cursor: number): number {
  let i = cursor;
  while (i > 0 && !isWordAt(buffer, getPreviousGraphemeOffset(buffer, i))) {
    i = getPreviousGraphemeOffset(buffer, i);
  }
  while (i > 0 && isWordAt(buffer, getPreviousGraphemeOffset(buffer, i))) {
    i = getPreviousGraphemeOffset(buffer, i);
  }
  return i;
}

/** Offset just past the end of the word after `cursor` (skipping non-word characters first). */
export function nextWordOffset(buffer: string, cursor: number): number {
  let i = cursor;
  while (i < buffer.length && !isWordAt(buffer, i)) i = getNextGraphemeOffset(buffer, i);
  while (i < buffer.length && isWordAt(buffer, i)) i = getNextGraphemeOffset(buffer, i);
  return i;
}

/** Removes buffer[from, to) and puts the cursor at `from`. */
function deleteRange(state: ComposerState, from: number, to: number): void {
  if (to <= from) return;
  state.buffer = state.buffer.slice(0, from) + state.buffer.slice(to);
  state.cursor = from;
  state.historyIndex = -1;
}

/** The paste chip that ends exactly at `offset`, if any. */
function chipEndingAt(buffer: string, offset: number): string | undefined {
  for (const m of buffer.slice(0, offset).matchAll(PASTE_CHIP_RE)) {
    if ((m.index ?? 0) + m[0].length === offset) return m[0];
  }
  return undefined;
}

/** The paste chip that starts exactly at `offset`, if any. */
function chipStartingAt(buffer: string, offset: number): string | undefined {
  const m = new RegExp(PASTE_CHIP_RE.source, "y");
  m.lastIndex = offset;
  return m.exec(buffer)?.[0];
}

/** Splits text into spans, giving paste chips their own style. */
function textSpans(source: string, style: string): Line {
  // A tab is drawn as the TAB_WIDTH spaces it is measured as.
  const text = source.includes("\t") ? source.replace(/\t/g, " ".repeat(TAB_WIDTH)) : source;
  const out: Line = [];
  let last = 0;
  for (const m of text.matchAll(PASTE_CHIP_RE)) {
    const at = m.index ?? 0;
    if (at > last) out.push({ text: text.slice(last, at), style });
    out.push({ text: m[0], style: "prompt.chip" });
    last = at + m[0].length;
  }
  if (last < text.length || out.length === 0) out.push({ text: text.slice(last), style });
  return out;
}

/** The prompt symbol and a hint, clipped (with "…") to `room` columns. */
function fitPrompt(symbol: string, hint: string, room: number): Line {
  return truncateLine(
    [
      { text: symbol, style: "prompt.symbol" },
      { text: hint, style: "prompt.placeholder" },
    ],
    room,
  );
}

export const composerComponent: Component<ComposerState> = {
  id: "composer",
  render(state: ComposerState, ctx?: RenderCtx): Line[] {
    const symbol = state.promptSymbol || "> ";
    const width = Math.max(ctx?.width || 80, 20);
    const boxWidth = composerBoxWidthFor(width);
    const innerWidth = Math.max(10, boxWidth - 4); // 2 borders + 2 paddings
    const isAscii = ctx?.caps?.unicode === "ascii";
    // Focused: accent border. While a turn runs the box stays but turns muted.
    const borderStyle = state.running ? "border.default" : "border.focus";
    const textStyle = state.running ? "text.muted" : "prompt.text";
    const hint = state.running ? "Enter to queue · Esc to interrupt" : state.placeholder || "";

    const cornerTL = isAscii ? "+" : "╭";
    const cornerTR = isAscii ? "+" : "╮";
    const cornerBL = isAscii ? "+" : "╰";
    const cornerBR = isAscii ? "+" : "╯";
    const borderH = isAscii ? "-" : "─";
    const borderV = isAscii ? "|" : "│";

    const prefixWidth = stringWidth(symbol);
    const contPrefixWidth = 2;

    // No cursor glyph is drawn: the renderer places the hardware cursor at
    // getComposerCursorPosition, so there is exactly one cursor.
    if (ctx?.density === "compact") {
      if (!state.buffer) {
        return [fitPrompt(symbol, hint, Math.max(1, width - 1))];
      }

      const visualLines = splitIntoVisualLines(
        state.buffer,
        innerWidth,
        prefixWidth,
        contPrefixWidth,
      );
      return visualLines.map((v, i) => [
        { text: i === 0 ? symbol : "  ", style: "prompt.symbol" },
        ...textSpans(v.text, textStyle),
      ]);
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

    // Rendering never writes to the state: the first visible row is derived here
    // from the stored offset and the cursor (the input handler stores it).
    const scrollOffset = effectiveScroll(
      state.scrollOffset ?? 0,
      visualRow,
      visualLines.length,
      maxVisible,
    );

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
        { text: cornerTL, style: borderStyle },
        { text: topBarText, style: borderStyle },
        { text: cornerTR, style: borderStyle },
      ],
    ];

    if (!state.buffer) {
      // The symbol and the hint are cut to the box: the right border never moves.
      const prompt = fitPrompt(symbol, hint, innerWidth);
      const padding = " ".repeat(Math.max(0, innerWidth - lineWidth(prompt)));
      result.push([
        { text: `${borderV} `, style: borderStyle },
        ...prompt,
        { text: padding },
        { text: ` ${borderV}`, style: borderStyle },
      ]);
    } else {
      for (let r = 0; r < visibleLines.length; r++) {
        const v = visibleLines[r];
        if (!v) continue;
        const actualRow = scrollOffset + r;
        const prefix = actualRow === 0 ? symbol : "  ";
        const curPrefixWidth = actualRow === 0 ? prefixWidth : contPrefixWidth;
        const usedWidth = curPrefixWidth + stringWidth(v.text);
        const padding = " ".repeat(Math.max(0, innerWidth - usedWidth));

        result.push([
          { text: `${borderV} `, style: borderStyle },
          { text: prefix, style: "prompt.symbol" },
          ...textSpans(v.text, textStyle),
          { text: padding },
          { text: ` ${borderV}`, style: borderStyle },
        ]);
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
      { text: cornerBL, style: borderStyle },
      { text: bottomBarText, style: borderStyle },
      { text: cornerBR, style: borderStyle },
    ]);

    return result;
  },

  handleInput(ev: InputEvent, state: ComposerState, ctx?: RenderCtx): string | null {
    const result = handleKeyEvent(ev, state, ctx);
    syncScroll(state, ctx);
    return result;
  },
};

/** Stores the first visible row for the cursor's new position (the one place it is written). */
function syncScroll(state: ComposerState, ctx?: RenderCtx): void {
  if (ctx?.density === "compact") return;
  const symbol = state.promptSymbol || "> ";
  const boxWidth = composerBoxWidthFor(Math.max(ctx?.width || 80, 20));
  const visualLines = splitIntoVisualLines(
    state.buffer,
    Math.max(10, boxWidth - 4),
    stringWidth(symbol),
    2,
  );
  const { visualRow } = getCursorVisualPosition(visualLines, state.cursor);
  state.scrollOffset = effectiveScroll(
    state.scrollOffset ?? 0,
    visualRow,
    visualLines.length,
    state.maxVisibleLines ?? 6,
  );
}

function handleKeyEvent(ev: InputEvent, state: ComposerState, ctx?: RenderCtx): string | null {
  const symbol = state.promptSymbol || "> ";
  const width = Math.max(ctx?.width || 80, 20);
  const boxWidth = composerBoxWidthFor(width);
  const innerWidth = Math.max(10, boxWidth - 4);
  const prefixWidth = stringWidth(symbol);
  const contPrefixWidth = 2;

  if (ev.type === "paste") {
    // Tabs stay tabs: the text sent to the model is what was pasted. They are
    // measured and drawn as TAB_WIDTH columns (see graphemeWidth).
    const normalized = ev.text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    // A big paste (many lines, or very long) is shown as a chip; the real text goes out on submit.
    const inserted =
      normalized.split("\n").length > PASTE_COLLAPSE_LINES ||
      normalized.length > PASTE_COLLAPSE_CHARS
        ? collapsePaste(state, normalized)
        : normalized;
    state.buffer =
      state.buffer.slice(0, state.cursor) + inserted + state.buffer.slice(state.cursor);
    state.cursor += inserted.length;
    state.historyIndex = -1;
    return null;
  }

  if (ev.type !== "key" || ev.kind === "release") return null;

  if (ev.key === "enter") {
    if (ev.shift || ev.alt) {
      // Shift+Enter / Alt+Enter / Ctrl+J: newline
      state.buffer = `${state.buffer.slice(0, state.cursor)}\n${state.buffer.slice(state.cursor)}`;
      state.cursor++;
      state.historyIndex = -1;
      return null;
    }
    if (state.cursor > 0 && state.buffer[state.cursor - 1] === "\\") {
      // A line ending in "\" continues: the backslash becomes the newline.
      state.buffer = `${state.buffer.slice(0, state.cursor - 1)}\n${state.buffer.slice(state.cursor)}`;
      state.historyIndex = -1;
      return null;
    }
    // Paste chips are replaced by the text they stand for.
    const submitted = expandPastes(state);
    if (submitted.trim()) {
      state.history.push(submitted);
    }
    state.buffer = "";
    state.cursor = 0;
    state.historyIndex = -1;
    state.draft = undefined;
    state.pastes = undefined;
    state.scrollOffset = 0;
    return submitted;
  }

  if (ev.key === "backspace") {
    if (ev.alt || ev.ctrl) {
      // Alt+Backspace and Ctrl+Backspace: delete the word before the cursor.
      deleteRange(state, previousWordOffset(state.buffer, state.cursor), state.cursor);
      return null;
    }
    if (state.cursor > 0) {
      // A whole paste chip goes at once.
      const chip = chipEndingAt(state.buffer, state.cursor);
      const prevOffset = chip
        ? state.cursor - chip.length
        : getPreviousGraphemeOffset(state.buffer, state.cursor);
      deleteRange(state, prevOffset, state.cursor);
    }
    return null;
  }

  if (ev.key === "delete") {
    if (state.cursor < state.buffer.length) {
      const chip = chipStartingAt(state.buffer, state.cursor);
      const nextOffset = chip
        ? state.cursor + chip.length
        : getNextGraphemeOffset(state.buffer, state.cursor);
      deleteRange(state, state.cursor, nextOffset);
    }
    return null;
  }

  if (ev.key === "left") {
    // Ctrl+Left / Alt+Left move by word.
    if (ev.ctrl || ev.alt) {
      state.cursor = previousWordOffset(state.buffer, state.cursor);
    } else if (state.cursor > 0) {
      state.cursor = getPreviousGraphemeOffset(state.buffer, state.cursor);
    }
    return null;
  }

  if (ev.key === "right") {
    if (ev.ctrl || ev.alt) {
      state.cursor = nextWordOffset(state.buffer, state.cursor);
    } else if (state.cursor < state.buffer.length) {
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

  // Alt+B / Alt+F move by word (readline style).
  if (ev.key === "char" && ev.alt && !ev.ctrl) {
    if (ev.text === "b") {
      state.cursor = previousWordOffset(state.buffer, state.cursor);
      return null;
    }
    if (ev.text === "f") {
      state.cursor = nextWordOffset(state.buffer, state.cursor);
      return null;
    }
  }

  // Ctrl shortcuts. A / E / U / K work on the current line (between newlines), not the whole buffer.
  if (ev.key === "char" && ev.ctrl) {
    if (ev.text === "a") {
      state.cursor = lineStartOf(state.buffer, state.cursor);
      return null;
    }
    if (ev.text === "e") {
      state.cursor = lineEndOf(state.buffer, state.cursor);
      return null;
    }
    if (ev.text === "u") {
      deleteRange(state, lineStartOf(state.buffer, state.cursor), state.cursor);
      return null;
    }
    if (ev.text === "k") {
      deleteRange(state, state.cursor, lineEndOf(state.buffer, state.cursor));
      return null;
    }
    if (ev.text === "w") {
      deleteRange(state, previousWordOffset(state.buffer, state.cursor), state.cursor);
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
        // Keep what is being typed; Down past the newest entry brings it back.
        state.draft = state.buffer;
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
        state.buffer = state.draft ?? "";
        state.draft = undefined;
      }
      state.cursor = state.buffer.length;
      state.scrollOffset = 0;
    }
    return null;
  }

  if (ev.text && !ev.ctrl && !ev.alt) {
    state.buffer = state.buffer.slice(0, state.cursor) + ev.text + state.buffer.slice(state.cursor);
    state.cursor += ev.text.length;
    state.historyIndex = -1;
  }

  return null;
}
