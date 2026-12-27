import {
  type BlockKind,
  type Component,
  createBlock,
  type HistoryBlock,
  type Line,
  type RenderCtx,
  renderBlockLines,
} from "@rylow/tui";
import type { InteractiveState } from "./types.js";

/**
 * Committing history as blocks. A block keeps what it shows (the props of a
 * component, or a render function) and the renderer lays it out again at the
 * width it draws at, so a resize or a theme change never leaves stale rows.
 * Plain `state.committedLines.push(line)` still works: such lines are shown as
 * they are (wrapped to the width), they just cannot re-flow boxes or tables.
 */

/** Rendering context kept with a block: everything but what the renderer decides at draw time. */
function creationCtx(ctx: RenderCtx): RenderCtx {
  // The live animation state (shimmer, stall) belongs to the frame, not to the block.
  return { ...ctx, fx: undefined };
}

/** Draw-time context: the creation context with the renderer's width, size, caps and theme. */
function drawCtx(base: RenderCtx, at: RenderCtx): RenderCtx {
  return { ...base, width: at.width, rows: at.rows, theme: at.theme, caps: at.caps, fx: at.fx };
}

/**
 * Pushes a block onto the history and returns it. `render` gets the context of
 * the moment it is drawn (width, caps, theme) and must not depend on anything
 * that changes later, except through bumpBlock.
 */
export function commitBlock(
  state: InteractiveState,
  kind: BlockKind,
  render: (ctx: RenderCtx) => Line[],
  ctx: RenderCtx,
): HistoryBlock {
  const block = createBlock(kind, render);
  state.committedLines.push(...renderBlockLines(block, ctx));
  return block;
}

/** A block drawn by a tui component from fixed props (not yet in the history). */
export function componentBlock<P>(
  kind: BlockKind,
  component: Component<P>,
  props: P,
  ctx: RenderCtx,
): HistoryBlock {
  const base = creationCtx(ctx);
  return createBlock(kind, (at) => component.render(props, drawCtx(base, at)));
}

/** Pushes a block drawn by a tui component from fixed props onto the history. */
export function commitComponent<P>(
  state: InteractiveState,
  kind: BlockKind,
  component: Component<P>,
  props: P,
  ctx: RenderCtx,
): HistoryBlock {
  const block = componentBlock(kind, component, props, ctx);
  state.committedLines.push(...renderBlockLines(block, ctx));
  return block;
}

/**
 * A block of fixed rows (notices, errors, command output). The rows are
 * wrapped to the width by the renderer; the block still follows the theme and
 * can be told apart from loose lines.
 */
export function commitFixedBlock(
  state: InteractiveState,
  kind: BlockKind,
  lines: Line[],
  ctx: RenderCtx,
): HistoryBlock {
  return commitBlock(state, kind, () => lines, ctx);
}
