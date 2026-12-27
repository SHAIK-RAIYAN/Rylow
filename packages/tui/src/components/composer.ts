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
  /** Fixed number of visible rows; unset: the composer grows to about 40% of the terminal rows. */
  maxVisibleLines?: number | undefined;
  /** First visible row; kept up to date by `handleInput`, never by `render`. */
  scrollOffset?: number | undefined;
  /** The text being typed when the user pressed Up into history; Down past the newest entry brings it back. */
  draft?: string | undefined;
  /** Large pastes collapsed to a chip in `buffer`: chip text -> the real text (restored on submit). */
  pastes?: Record<string, string> | undefined;
  /** Number of the last paste chip made in this draft (chips are numbered #1, #2, ...). */
  chipSeq?: number | undefined;
  /** A turn is running: the composer is dimmed and says Enter queues the prompt. */
  running?: boolean | undefined;
  /** Text removed by the last kill command (Ctrl+K/U/W, Alt+D); Ctrl+Y inserts it. */
  killRing?: string | undefined;
  /** The previous key was a kill: the next kill in the same direction extends the ring. */
  lastKill?: "back" | "forward" | undefined;
  /** Column that Up/Down try to keep while moving through lines of different lengths. */
  goalCol?: number | undefined;
  /** Shell mode: "!" typed on an empty prompt. The buffer holds the command without the "!". */
  shellMode?: boolean | undefined;
  /** The last draft cleared with Esc Esc or Ctrl+C; Up or Ctrl+Z on an empty prompt brings it back once. */
  clearedDraft?:
    | {
        buffer: string;
        pastes?: Record<string, string> | undefined;
        shellMode?: boolean | undefined;
      }
    | undefined;
  /** When Esc was last pressed on a draft (for Esc Esc). */
  lastEscAt?: number | undefined;
  /** Clock for Esc Esc (default Date.now); the app injects its own. */
  clock?: (() => number) | undefined;
  /** Reverse history search (Ctrl+R) in progress. */
  search?: HistorySearch | undefined;
  /**
   * Gray text shown at the cursor that is not in the buffer (live speech partials). It is replaced
   * on every update and never submitted; the cursor is drawn after it.
   */
  ghost?: string | undefined;
}

/** What is drawn: the buffer with the ghost text inserted at the cursor. */
interface View {
  buffer: string;
  cursor: number;
  /** [start, end) of the ghost text in `buffer`. */
  ghost?: [number, number] | undefined;
}

function viewOf(state: ComposerState): View {
  const g = state.ghost;
  if (!g || state.search) return { buffer: state.buffer, cursor: state.cursor };
  const at = Math.min(state.cursor, state.buffer.length);
  return {
    buffer: state.buffer.slice(0, at) + g + state.buffer.slice(at),
    cursor: at + g.length,
    ghost: [at, at + g.length],
  };
}

/** State of the Ctrl+R reverse incremental search. */
export interface HistorySearch {
  query: string;
  /** Index in `history` of the current match, or -1 when nothing matches. */
  match: number;
  /** What the composer held before the search began; Esc puts it back. */
  origBuffer: string;
  origCursor: number;
  origShell: boolean;
}

/** A paste of more than this many lines collapses to a `[Pasted text #1 · N lines]` chip. */
export const PASTE_COLLAPSE_LINES = 3;

/** A paste longer than this many characters collapses too, even on one line. */
export const PASTE_COLLAPSE_CHARS = 800;

/** Longest Esc-to-Esc gap that counts as a double Esc. */
export const DOUBLE_ESC_MS = 500;

const PASTE_CHIP_RE = /\[Pasted text #\d+ · \d+ (?:lines?|chars)\]/g;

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

// Bidi controls, zero-width spaces/marks and the BOM.
const INVISIBLE_ALWAYS = /[​‎‏‪-‮⁦-⁩﻿]/g;

/**
 * Removes characters that are invisible but change what a prompt means (bidi
 * overrides, zero-width spaces, BOM: "Trojan source" tricks). Everything else
 * is kept. ZWJ and ZWNJ stay between two non-ASCII characters, where emoji
 * sequences and Persian or Indic scripts need them, and go anywhere else.
 */
export function stripInvisibleControls(text: string): string {
  let out = text.replace(INVISIBLE_ALWAYS, "");
  if (out.includes("‌") || out.includes("‍")) {
    const chars = Array.from(out);
    out = chars
      .filter((c, i) => {
        if (c !== "‌" && c !== "‍") return true;
        const prev = chars[i - 1];
        const next = chars[i + 1];
        return (
          prev !== undefined &&
          next !== undefined &&
          (prev.codePointAt(0) ?? 0) > 127 &&
          (next.codePointAt(0) ?? 0) > 127
        );
      })
      .join("");
  }
  return out;
}

/** True when every non-empty line of a paste looks like a file path or file URL. */
function looksLikePaths(text: string): boolean {
  const lines = text.split("\n").filter((l) => l.trim() !== "");
  if (lines.length === 0) return false;
  return lines.every((l) =>
    /^\s*["']?(?:file:\/\/|[A-Za-z]:[\\/]|\\\\|\/|~[\\/]|\.{1,2}[\\/])[^\n]*$/.test(l),
  );
}

function pasteLineCount(text: string): number {
  return text.replace(/\n+$/, "").split("\n").length;
}

/** Makes the chip for a big paste and remembers the text it stands for. */
function collapsePaste(state: ComposerState, text: string): string {
  const lines = pasteLineCount(text);
  const n = (state.chipSeq ?? 0) + 1;
  state.chipSeq = n;
  const size = lines > 1 ? `${lines} lines` : `${text.length} chars`;
  const chip = `[Pasted text #${n} · ${size}]`;
  state.pastes = { ...(state.pastes ?? {}), [chip]: text };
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
    // Graphemes inside a paste chip: it wraps as one piece, never in the middle.
    const inChip = new Uint8Array(graphemes.length);
    for (const [a, b] of chipRanges(rawLine)) {
      for (let k = 0; k < graphemes.length; k++) {
        const start = k === 0 ? 0 : (ends[k - 1] ?? 0);
        if (start >= a && (ends[k] ?? 0) <= b) inChip[k] = 1;
      }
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
        if (!inChip[cur - 1] && (g === " " || g === "\t" || g === "-" || g === "/")) {
          lastBreak = cur;
        }
        // The start of a chip is a place to wrap even without a space before it.
        if (cur < graphemes.length && inChip[cur] && !inChip[cur - 1]) lastBreak = cur;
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

/** Rows of text the composer shows at once: fixed when set, else about 40% of the terminal. */
export function composerMaxRows(
  state: Pick<ComposerState, "maxVisibleLines">,
  ctx?: Pick<RenderCtx, "rows">,
): number {
  if (state.maxVisibleLines !== undefined) return Math.max(1, state.maxVisibleLines);
  const rows = ctx?.rows;
  if (!rows) return 6;
  // 40% of the screen, less the box's two border rows.
  return Math.max(3, Math.floor(rows * 0.4) - 2);
}

/** The prompt symbol: "! " in shell mode, else the configured one. */
function symbolOf(state: ComposerState): string {
  return state.shellMode ? "! " : state.promptSymbol || "> ";
}

interface Geometry {
  symbol: string;
  innerWidth: number;
  prefixWidth: number;
}

const CONT_PREFIX_WIDTH = 2;

function geometryOf(state: ComposerState, ctx?: RenderCtx): Geometry {
  const symbol = symbolOf(state);
  const width = Math.max(ctx?.width || 80, 20);
  const boxWidth = composerBoxWidthFor(width);
  return { symbol, innerWidth: Math.max(10, boxWidth - 4), prefixWidth: stringWidth(symbol) };
}

function layoutOf(state: ComposerState, ctx?: RenderCtx): VisualLine[] {
  const g = geometryOf(state, ctx);
  return splitIntoVisualLines(viewOf(state).buffer, g.innerWidth, g.prefixWidth, CONT_PREFIX_WIDTH);
}

/**
 * Computes hardware terminal cursor position relative to composer top-left.
 */
export function getComposerCursorPosition(
  state: ComposerState,
  ctx?: RenderCtx,
): { row: number; col: number } | null {
  const g = geometryOf(state, ctx);
  const view = viewOf(state);

  if (ctx?.density === "compact") {
    if (!view.buffer) return { row: 0, col: g.prefixWidth };
    const visualLines = layoutOf(state, ctx);
    const { visualRow, visualCol } = getCursorVisualPosition(visualLines, view.cursor);
    const prefixW = visualRow === 0 ? g.prefixWidth : CONT_PREFIX_WIDTH;
    return { row: visualRow, col: prefixW + visualCol };
  }

  // Bordered Box
  if (!view.buffer) return { row: 1, col: 2 + g.prefixWidth };

  const visualLines = layoutOf(state, ctx);
  const { visualRow, visualCol } = getCursorVisualPosition(visualLines, view.cursor);
  const scrollOffset = effectiveScroll(
    state.scrollOffset ?? 0,
    visualRow,
    visualLines.length,
    composerMaxRows(state, ctx),
  );

  const rowInBox = 1 + (visualRow - scrollOffset);
  const prefixW = visualRow === 0 ? g.prefixWidth : CONT_PREFIX_WIDTH;
  return { row: rowInBox, col: 2 + prefixW + visualCol };
}

/** The "search:" row shown above the composer during Ctrl+R, or undefined when no search runs. */
export function historySearchLine(state: ComposerState, ctx: RenderCtx): Line | undefined {
  const search = state.search;
  if (!search) return undefined;
  const dot = ctx.caps.unicode === "ascii" ? "-" : "·";
  const found = search.match >= 0 || search.query === "";
  const row: Line = [
    { text: "  search: ", style: "text.muted" },
    { text: search.query, style: found ? "accent" : "error" },
    ...(search.query !== "" && search.match < 0
      ? [{ text: "  no match", style: "text.subtle" }]
      : []),
    {
      text: `  ${dot} Ctrl+R older ${dot} Enter use ${dot} Esc cancel`,
      style: "text.subtle",
    },
  ];
  return truncateLine(row, Math.max(1, ctx.width - 1));
}

/** Terminal column of the cursor in the search row. */
export function historySearchCursorCol(state: ComposerState): number {
  return 10 + stringWidth(state.search?.query ?? "");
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

/** [start, end) of every paste chip in the buffer. */
function chipRanges(buffer: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  if (!buffer.includes("[Pasted text #")) return out;
  for (const m of buffer.matchAll(PASTE_CHIP_RE)) {
    const at = m.index ?? 0;
    out.push([at, at + m[0].length]);
  }
  return out;
}

/** Widens [from, to) so no paste chip is cut in half: a chip goes whole or stays. */
function widenToChips(buffer: string, from: number, to: number): [number, number] {
  let a = from;
  let b = to;
  for (const [s, e] of chipRanges(buffer)) {
    if (s < b && e > a) {
      a = Math.min(a, s);
      b = Math.max(b, e);
    }
  }
  return [a, b];
}

/** Moves the cursor out of a chip: a chip is one unit, the cursor sits before or after it. */
function snapOutOfChip(state: ComposerState, before: number): void {
  for (const [s, e] of chipRanges(state.buffer)) {
    if (state.cursor > s && state.cursor < e) {
      state.cursor = state.cursor >= before ? e : s;
      return;
    }
  }
}

/** Removes buffer[from, to) (whole chips only) and puts the cursor at the start; returns the removed text. */
function deleteRange(state: ComposerState, from: number, to: number): string {
  const [a, b] = widenToChips(state.buffer, from, to);
  if (b <= a) return "";
  const removed = state.buffer.slice(a, b);
  state.buffer = state.buffer.slice(0, a) + state.buffer.slice(b);
  state.cursor = a;
  state.historyIndex = -1;
  return removed;
}

/** A kill: deletes the range and keeps the text for Ctrl+Y; kills in a row extend one entry. */
function kill(
  state: ComposerState,
  from: number,
  to: number,
  dir: "back" | "forward",
  prev: "back" | "forward" | undefined,
): void {
  const removed = deleteRange(state, from, to);
  if (!removed) {
    return;
  }
  if (prev === dir && state.killRing !== undefined) {
    state.killRing = dir === "back" ? removed + state.killRing : state.killRing + removed;
  } else {
    state.killRing = removed;
  }
  state.lastKill = dir;
}

interface StyleRange {
  start: number;
  end: number;
  style: string;
}

/** Spans of the buffer that get their own style: paste chips, a leading /command, @file mentions. */
function highlightRanges(state: ComposerState, view: View = viewOf(state)): StyleRange[] {
  const buffer = view.buffer;
  const out: StyleRange[] = [];
  for (const [start, end] of chipRanges(buffer)) out.push({ start, end, style: "prompt.chip" });
  if (!state.shellMode) {
    // "/help" is a command; "/usr/bin/node" is a path and stays plain.
    const cmd = /^\/[^\s/]*(?=\s|$)/.exec(buffer);
    if (cmd) out.push({ start: 0, end: cmd[0].length, style: "accent" });
  }
  for (const m of buffer.matchAll(/(^|\s)(@"[^"\n]+"|@[^\s@"]+)/g)) {
    const start = (m.index ?? 0) + (m[1]?.length ?? 0);
    out.push({ start, end: start + (m[2]?.length ?? 0), style: "accent.secondary" });
  }
  if (view.ghost) {
    // The ghost text is gray whatever it touches: it cuts the ranges it overlaps.
    const [gs, ge] = view.ghost;
    const cut: StyleRange[] = [];
    for (const r of out) {
      if (r.end <= gs || r.start >= ge) cut.push(r);
      else {
        if (r.start < gs) cut.push({ ...r, end: gs });
        if (r.end > ge) cut.push({ ...r, start: ge });
      }
    }
    cut.push({ start: gs, end: ge, style: "text.subtle" });
    cut.sort((a, b) => a.start - b.start);
    return cut;
  }
  out.sort((a, b) => a.start - b.start);
  return out;
}

/** A tab is drawn as the TAB_WIDTH spaces it is measured as. */
const expandTabs = (text: string): string =>
  text.includes("\t") ? text.replace(/\t/g, " ".repeat(TAB_WIDTH)) : text;

/** The spans of one visual line: base style with the highlight ranges laid over it. */
function lineSpans(v: VisualLine, ranges: StyleRange[], base: string): Line {
  const out: Line = [];
  let at = v.startOffset;
  for (const r of ranges) {
    if (r.end <= v.startOffset || r.start >= v.endOffset) continue;
    // Ranges can overlap ("@" typed right before a paste chip): text already
    // drawn by an earlier range is never drawn twice.
    const s = Math.max(r.start, v.startOffset, at);
    const e = Math.min(r.end, v.endOffset);
    if (e <= s) continue;
    if (s > at)
      out.push({
        text: expandTabs(v.text.slice(at - v.startOffset, s - v.startOffset)),
        style: base,
      });
    out.push({
      text: expandTabs(v.text.slice(s - v.startOffset, e - v.startOffset)),
      style: r.style,
    });
    at = e;
  }
  if (at < v.endOffset || out.length === 0) {
    out.push({ text: expandTabs(v.text.slice(at - v.startOffset)), style: base });
  }
  return out;
}

/** The prompt symbol and a hint, clipped (with "…") to `room` columns. */
function fitPrompt(symbol: string, symbolStyle: string, hint: string, room: number): Line {
  return truncateLine(
    [
      { text: symbol, style: symbolStyle },
      { text: hint, style: "prompt.placeholder" },
    ],
    room,
  );
}

export const composerComponent: Component<ComposerState> = {
  id: "composer",
  render(state: ComposerState, ctx?: RenderCtx): Line[] {
    const g = geometryOf(state, ctx);
    const { symbol, innerWidth, prefixWidth } = g;
    const width = Math.max(ctx?.width || 80, 20);
    const boxWidth = composerBoxWidthFor(width);
    const isAscii = ctx?.caps?.unicode === "ascii";
    // Focused: accent border. While a turn runs the box stays but turns muted.
    const borderStyle = state.running ? "border.default" : "border.focus";
    const textStyle = state.running ? "text.muted" : "prompt.text";
    const symbolStyle = state.shellMode && !state.running ? "warning" : "prompt.symbol";
    const hint = state.running
      ? "Enter to queue"
      : state.shellMode
        ? "Run a shell command"
        : state.placeholder || "";

    const cornerTL = isAscii ? "+" : "╭";
    const cornerTR = isAscii ? "+" : "╮";
    const cornerBL = isAscii ? "+" : "╰";
    const cornerBR = isAscii ? "+" : "╯";
    const borderH = isAscii ? "-" : "─";
    const borderV = isAscii ? "|" : "│";

    const view = viewOf(state);
    const ranges = view.buffer ? highlightRanges(state, view) : [];

    // No cursor glyph is drawn: the renderer places the hardware cursor at
    // getComposerCursorPosition, so there is exactly one cursor.
    if (ctx?.density === "compact") {
      if (!view.buffer) {
        return [fitPrompt(symbol, symbolStyle, hint, Math.max(1, width - 1))];
      }
      return layoutOf(state, ctx).map((v, i) => [
        { text: i === 0 ? symbol : "  ", style: symbolStyle },
        ...lineSpans(v, ranges, textStyle),
      ]);
    }

    // Bordered Box rendering
    const visualLines = layoutOf(state, ctx);
    const { visualRow } = getCursorVisualPosition(visualLines, view.cursor);
    const maxVisible = composerMaxRows(state, ctx);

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

    if (!view.buffer) {
      // The symbol and the hint are cut to the box: the right border never moves.
      const prompt = fitPrompt(symbol, symbolStyle, hint, innerWidth);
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
        const curPrefixWidth = actualRow === 0 ? prefixWidth : CONT_PREFIX_WIDTH;
        const usedWidth = curPrefixWidth + stringWidth(v.text);
        const padding = " ".repeat(Math.max(0, innerWidth - usedWidth));

        result.push([
          { text: `${borderV} `, style: borderStyle },
          { text: prefix, style: actualRow === 0 ? symbolStyle : "prompt.symbol" },
          ...lineSpans(v, ranges, textStyle),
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
    const before = state.cursor;
    const result = handleKeyEvent(ev, state, ctx);
    if (state.cursor !== before) snapOutOfChip(state, before);
    syncScroll(state, ctx);
    return result;
  },
};

/** Stores the first visible row for the cursor's new position (the one place it is written). */
function syncScroll(state: ComposerState, ctx?: RenderCtx): void {
  if (ctx?.density === "compact") return;
  const visualLines = layoutOf(state, ctx);
  const { visualRow } = getCursorVisualPosition(visualLines, viewOf(state).cursor);
  state.scrollOffset = effectiveScroll(
    state.scrollOffset ?? 0,
    visualRow,
    visualLines.length,
    composerMaxRows(state, ctx),
  );
}

/** Puts text into the composer as if typed or recalled: a leading "!" means shell mode. */
export function loadComposerText(state: ComposerState, text: string): void {
  if (text.startsWith("!") && !text.startsWith("!!") && text.length > 1) {
    state.shellMode = true;
    state.buffer = text.slice(1);
  } else {
    state.shellMode = false;
    state.buffer = text;
  }
  state.cursor = state.buffer.length;
  state.scrollOffset = 0;
}

/** Empties the composer but keeps the draft so Up or Ctrl+Z can bring it back. */
export function clearDraft(state: ComposerState): void {
  if (state.buffer !== "") {
    state.clearedDraft = {
      buffer: state.buffer,
      pastes: state.pastes,
      shellMode: state.shellMode,
    };
  }
  state.buffer = "";
  state.cursor = 0;
  state.historyIndex = -1;
  state.draft = undefined;
  state.pastes = undefined;
  state.chipSeq = undefined;
  state.shellMode = false;
  state.scrollOffset = 0;
  state.lastEscAt = undefined;
}

/** Brings back the last cleared draft (once). Only on an empty composer. */
export function restoreClearedDraft(state: ComposerState): boolean {
  const saved = state.clearedDraft;
  if (!saved || state.buffer !== "") return false;
  state.clearedDraft = undefined;
  state.buffer = saved.buffer;
  state.pastes = saved.pastes;
  state.shellMode = saved.shellMode === true;
  state.cursor = state.buffer.length;
  state.historyIndex = -1;
  state.scrollOffset = 0;
  return true;
}

function insertText(state: ComposerState, text: string): void {
  state.buffer = state.buffer.slice(0, state.cursor) + text + state.buffer.slice(state.cursor);
  state.cursor += text.length;
  state.historyIndex = -1;
}

// --- Ctrl+R reverse incremental search --------------------------------------------------

/** Index of the newest history entry at or before `from` that contains `query` (case-insensitive), or -1. */
export function findHistoryMatch(history: readonly string[], query: string, from: number): number {
  const needle = query.toLowerCase();
  for (let i = Math.min(from, history.length - 1); i >= 0; i--) {
    if ((history[i] ?? "").toLowerCase().includes(needle)) return i;
  }
  return -1;
}

function startSearch(state: ComposerState): void {
  state.search = {
    query: "",
    match: -1,
    origBuffer: state.buffer,
    origCursor: state.cursor,
    origShell: state.shellMode === true,
  };
  searchStep(state, state.history.length - 1);
}

/** Looks for a match at or before `from` and shows it in the composer (or the original draft when none). */
function searchStep(state: ComposerState, from: number): void {
  const s = state.search;
  if (!s) return;
  s.match = findHistoryMatch(state.history, s.query, from);
  if (s.match >= 0) {
    loadComposerText(state, state.history[s.match] ?? "");
  } else {
    state.buffer = s.origBuffer;
    state.cursor = s.origCursor;
    state.shellMode = s.origShell;
  }
}

function endSearch(state: ComposerState, accept: boolean): void {
  const s = state.search;
  if (!s) return;
  state.search = undefined;
  if (accept && s.match >= 0) {
    state.historyIndex = s.match;
    state.draft = s.origShell ? `!${s.origBuffer}` : s.origBuffer;
  } else {
    state.buffer = s.origBuffer;
    state.cursor = s.origCursor;
    state.shellMode = s.origShell;
  }
}

/** Keys while a search runs. Returns true when the key was used up by the search. */
function handleSearchKey(ev: InputEvent, state: ComposerState): boolean {
  const s = state.search;
  if (!s || ev.type !== "key") return false;
  if (ev.key === "escape") {
    endSearch(state, false);
    return true;
  }
  if (ev.key === "enter" && !ev.shift && !ev.alt) {
    endSearch(state, true);
    return true;
  }
  if (ev.key === "char" && ev.ctrl && !ev.alt) {
    if (ev.text === "r") {
      if (s.match >= 0) searchStep(state, s.match - 1);
      else if (s.query === "") searchStep(state, state.history.length - 1);
      return true;
    }
    if (ev.text === "g" || ev.text === "c") {
      endSearch(state, false);
      return true;
    }
    if (ev.text === "u") {
      s.query = "";
      searchStep(state, state.history.length - 1);
      return true;
    }
  }
  if (ev.key === "backspace") {
    s.query = s.query.slice(0, getPreviousGraphemeOffset(s.query, s.query.length));
    searchStep(state, state.history.length - 1);
    return true;
  }
  if (ev.key === "char" && ev.text && !ev.ctrl && !ev.alt) {
    s.query += ev.text;
    const current = s.match >= 0 ? s.match : state.history.length - 1;
    searchStep(state, current);
    return true;
  }
  // Any other key (arrows, Home, Ctrl+A ...) takes the match and then does its normal job.
  endSearch(state, true);
  return false;
}

// --- keys -------------------------------------------------------------------------------

function handleKeyEvent(ev: InputEvent, state: ComposerState, ctx?: RenderCtx): string | null {
  if (ev.type === "paste") {
    if (state.search) endSearch(state, true);
    state.lastKill = undefined;
    state.goalCol = undefined;
    // Tabs stay tabs: the text sent to the model is what was pasted. They are
    // measured and drawn as TAB_WIDTH columns (see graphemeWidth).
    let normalized = ev.text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    // One line copied with its line break: the break is not part of what was meant.
    if (normalized.endsWith("\n") && !normalized.slice(0, -1).includes("\n")) {
      normalized = normalized.slice(0, -1);
    }
    // A big paste (many lines, or very long) is shown as a chip; the real text goes out on submit.
    // File paths stay as text: the model should see them where they were typed.
    const collapse =
      !looksLikePaths(normalized) &&
      (pasteLineCount(normalized) > PASTE_COLLAPSE_LINES ||
        normalized.length > PASTE_COLLAPSE_CHARS);
    insertText(state, collapse ? collapsePaste(state, normalized) : normalized);
    return null;
  }

  if (ev.type !== "key" || ev.kind === "release") return null;

  if (state.search && handleSearchKey(ev, state)) return null;

  // Bookkeeping that depends on what the previous key was.
  const wasKill = state.lastKill;
  state.lastKill = undefined;
  const goal = ev.key === "up" || ev.key === "down" ? state.goalCol : undefined;
  state.goalCol = undefined;
  if (ev.key !== "escape") state.lastEscAt = undefined;

  if (ev.key === "escape") {
    if (state.buffer === "") {
      if (state.shellMode) state.shellMode = false;
      return null;
    }
    const now = (state.clock ?? Date.now)();
    if (state.lastEscAt !== undefined && now - state.lastEscAt <= DOUBLE_ESC_MS) {
      clearDraft(state);
    } else {
      state.lastEscAt = now;
    }
    return null;
  }

  if (ev.key === "enter") {
    if (ev.shift || ev.alt) {
      // Shift+Enter / Alt+Enter / Ctrl+J: newline
      insertText(state, "\n");
      return null;
    }
    if (state.cursor > 0 && state.buffer[state.cursor - 1] === "\\") {
      // A line ending in "\" continues: the backslash becomes the newline.
      state.buffer = `${state.buffer.slice(0, state.cursor - 1)}\n${state.buffer.slice(state.cursor)}`;
      state.historyIndex = -1;
      return null;
    }
    // Paste chips are replaced by the text they stand for.
    const body = stripInvisibleControls(expandPastes(state));
    if (state.shellMode && !body.trim()) return null;
    const submitted = state.shellMode ? `!${body}` : body;
    if (submitted.trim()) {
      state.history.push(submitted);
    }
    state.buffer = "";
    state.cursor = 0;
    state.historyIndex = -1;
    state.draft = undefined;
    state.pastes = undefined;
    state.chipSeq = undefined;
    state.shellMode = false;
    state.clearedDraft = undefined;
    state.scrollOffset = 0;
    return submitted;
  }

  if (ev.key === "backspace") {
    if (ev.alt || ev.ctrl) {
      // Alt+Backspace and Ctrl+Backspace: delete the word before the cursor.
      kill(state, previousWordOffset(state.buffer, state.cursor), state.cursor, "back", wasKill);
      return null;
    }
    if (state.cursor > 0) {
      // A whole paste chip goes at once (deleteRange widens to chips).
      deleteRange(state, getPreviousGraphemeOffset(state.buffer, state.cursor), state.cursor);
    } else if (state.shellMode) {
      state.shellMode = false;
    }
    return null;
  }

  if (ev.key === "delete") {
    if (ev.ctrl || ev.alt) {
      kill(state, state.cursor, nextWordOffset(state.buffer, state.cursor), "forward", wasKill);
      return null;
    }
    if (state.cursor < state.buffer.length) {
      deleteRange(state, state.cursor, getNextGraphemeOffset(state.buffer, state.cursor));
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
    // Start of the visual line (the row as drawn); Ctrl+Home is the chat's, not ours.
    const lines = layoutOf(state, ctx);
    const { visualRow } = getCursorVisualPosition(lines, state.cursor);
    state.cursor = lines[visualRow]?.startOffset ?? 0;
    return null;
  }

  if (ev.key === "end") {
    const lines = layoutOf(state, ctx);
    const { visualRow } = getCursorVisualPosition(lines, state.cursor);
    state.cursor = lines[visualRow]?.endOffset ?? state.buffer.length;
    return null;
  }

  // Alt+B / Alt+F / Alt+D (readline style).
  if (ev.key === "char" && ev.alt && !ev.ctrl) {
    if (ev.text === "b") {
      state.cursor = previousWordOffset(state.buffer, state.cursor);
      return null;
    }
    if (ev.text === "f") {
      state.cursor = nextWordOffset(state.buffer, state.cursor);
      return null;
    }
    if (ev.text === "d") {
      kill(state, state.cursor, nextWordOffset(state.buffer, state.cursor), "forward", wasKill);
      return null;
    }
  }

  // Ctrl shortcuts. A / E / U / K work on the current line (between newlines), not the whole buffer.
  if (ev.key === "char" && ev.ctrl && !ev.alt) {
    switch (ev.text) {
      case "a":
        state.cursor = lineStartOf(state.buffer, state.cursor);
        return null;
      case "e":
        state.cursor = lineEndOf(state.buffer, state.cursor);
        return null;
      case "b":
        if (state.cursor > 0) state.cursor = getPreviousGraphemeOffset(state.buffer, state.cursor);
        return null;
      case "f":
        if (state.cursor < state.buffer.length) {
          state.cursor = getNextGraphemeOffset(state.buffer, state.cursor);
        }
        return null;
      case "u": {
        const start = lineStartOf(state.buffer, state.cursor);
        // At the start of a line, Ctrl+U joins it to the line above (so repeating clears everything).
        kill(
          state,
          start === state.cursor && start > 0 ? start - 1 : start,
          state.cursor,
          "back",
          wasKill,
        );
        return null;
      }
      case "k": {
        const end = lineEndOf(state.buffer, state.cursor);
        // At the end of a line, Ctrl+K takes the line break (joins the next line up).
        kill(
          state,
          state.cursor,
          end === state.cursor && end < state.buffer.length ? end + 1 : end,
          "forward",
          wasKill,
        );
        return null;
      }
      case "w":
        kill(state, previousWordOffset(state.buffer, state.cursor), state.cursor, "back", wasKill);
        return null;
      case "y":
        if (state.killRing) insertText(state, state.killRing);
        return null;
      case "d":
        // Ctrl+D deletes the character under the cursor (the app exits on an empty prompt).
        if (state.cursor < state.buffer.length) {
          deleteRange(state, state.cursor, getNextGraphemeOffset(state.buffer, state.cursor));
        }
        return null;
      case "r":
        startSearch(state);
        return null;
      case "z":
        restoreClearedDraft(state);
        return null;
      default:
        break;
    }
  }

  // Arrow Up: the line above, or the history from the top row
  if (ev.key === "up") {
    const lines = layoutOf(state, ctx);
    const { visualRow, visualCol } = getCursorVisualPosition(lines, state.cursor);

    if (visualRow > 0) {
      const col = goal ?? visualCol;
      state.cursor = getOffsetFromVisualPosition(lines, visualRow - 1, col);
      state.goalCol = col;
      return null;
    }

    // A draft cleared with Esc Esc comes back before the history is walked.
    if (state.buffer === "" && state.historyIndex === -1 && restoreClearedDraft(state)) return null;

    // History navigation
    if (state.history.length > 0) {
      if (state.historyIndex === -1) {
        // Keep what is being typed; Down past the newest entry brings it back.
        state.draft = (state.shellMode ? "!" : "") + state.buffer;
        state.historyIndex = state.history.length - 1;
      } else if (state.historyIndex > 0) {
        state.historyIndex--;
      }
      loadComposerText(state, state.history[state.historyIndex] ?? "");
    }
    return null;
  }

  // Arrow Down: the line below, or the history from the bottom row
  if (ev.key === "down") {
    const lines = layoutOf(state, ctx);
    const { visualRow, visualCol } = getCursorVisualPosition(lines, state.cursor);

    if (visualRow < lines.length - 1) {
      const col = goal ?? visualCol;
      state.cursor = getOffsetFromVisualPosition(lines, visualRow + 1, col);
      state.goalCol = col;
      return null;
    }

    // History navigation
    if (state.historyIndex !== -1) {
      if (state.historyIndex < state.history.length - 1) {
        state.historyIndex++;
        loadComposerText(state, state.history[state.historyIndex] ?? "");
      } else {
        state.historyIndex = -1;
        loadComposerText(state, state.draft ?? "");
        state.draft = undefined;
      }
    }
    return null;
  }

  if (ev.text && !ev.ctrl && !ev.alt) {
    // "!" on an empty prompt switches to shell mode (the "!" itself is the prompt symbol).
    if (ev.text === "!" && state.buffer === "" && !state.shellMode) {
      state.shellMode = true;
      return null;
    }
    insertText(state, ev.text);
  }

  return null;
}
