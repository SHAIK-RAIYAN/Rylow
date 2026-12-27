import type { RenderCtx } from "../components/types.js";
import type { Line } from "./interface.js";

/**
 * What a committed history block shows. The kind is only a label for tools
 * (tests, transcript export); layout never depends on it.
 */
export type BlockKind =
  | "welcome"
  | "user"
  | "assistant"
  | "reasoning"
  | "tool"
  | "output"
  | "diff"
  | "notice"
  | "error"
  | "command"
  | "lines";

/**
 * A semantic piece of committed history. The renderer lays it out again at the
 * current terminal width (and theme), so a resize never leaves stale wrapping,
 * half-width boxes or broken tables behind.
 *
 * `render` must be pure for a given (width, theme, version): the result is
 * cached per block x width x theme x version. Change what a block shows by
 * bumping `version` (see {@link bumpBlock}); the renderer then lays it out once more.
 */
export interface HistoryBlock {
  readonly id: string;
  readonly kind: BlockKind;
  /** Bumped when the content changes; part of the render cache key. */
  version: number;
  render(ctx: RenderCtx): Line[];
}

let nextBlockId = 1;

/** Creates a block. `render` receives the width, caps and theme of the moment it is drawn. */
export function createBlock(
  kind: BlockKind,
  render: (ctx: RenderCtx) => Line[],
  id?: string,
): HistoryBlock {
  return { id: id ?? `b${nextBlockId++}`, kind, version: 0, render };
}

/** Marks a block's content as changed so it is laid out again. */
export function bumpBlock(block: HistoryBlock): void {
  block.version += 1;
  edits += 1;
}

/** Counts block edits, so a renderer can tell cheaply that some layout is out of date. */
let edits = 0;
export function blockEditCount(): number {
  return edits;
}

/** Block that owns each stored line (set when a block is committed). */
const owners = new WeakMap<Line, HistoryBlock>();

/** The block a stored history line belongs to, or undefined for a plain line. */
export function blockOfLine(line: Line): HistoryBlock | undefined {
  return owners.get(line);
}

/**
 * Renders `block` and tags the resulting lines (fresh arrays) as belonging to
 * it. Push the result to the history: the lines keep the text at the width of
 * this call (for tests, plain output and the stored copy); the renderer
 * replaces them with a fresh layout at the width it draws at.
 */
export function renderBlockLines(block: HistoryBlock, ctx: RenderCtx): Line[] {
  const lines = block.render(ctx).map((line): Line => [...line]);
  for (const line of lines) owners.set(line, block);
  return lines;
}

/** Re-tags `lines` (for example the rows that replace an edited block in the history). */
export function tagLines(block: HistoryBlock, lines: Line[]): Line[] {
  for (const line of lines) owners.set(line, block);
  return lines;
}
