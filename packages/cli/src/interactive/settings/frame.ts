import * as os from "node:os";
import {
  approvalCardComponent,
  type Frame,
  getInputModalCursorCol,
  inputModalComponent,
  type Line,
  type RenderCtx,
  selectorComponent,
  shortenHome,
} from "@rylow/tui";
import type { InteractiveState } from "../types.js";

/**
 * The frame while the settings screen is open: the screen replaces the chat, and whatever the
 * person is being asked (an approval, a text field, a picker such as /model) is drawn at the
 * bottom of it. The history is passed through untouched so closing the screen restores the chat.
 */
export function buildSettingsFrame(state: InteractiveState, renderCtx: RenderCtx): Frame {
  const view = state.settings;
  const rows = renderCtx.rows ?? 24;
  let overlay: Line[] = [];
  let cursorInOverlay: { row: number; col: number } | null = null;
  if (state.approvalPrompt) {
    const p = state.approvalPrompt;
    overlay = approvalCardComponent.render(
      {
        tool: p.name,
        args: p.args,
        risk: p.risk,
        diff: p.diff,
        summary: p.summary,
        explanation: p.explanation,
        diffOffset: p.diffOffset,
        cwd: shortenHome(state.workspaceRoot, os.homedir()),
      },
      renderCtx,
    );
  } else if (state.inputModal) {
    overlay = inputModalComponent.render(state.inputModal, renderCtx);
    cursorInOverlay = { row: 1, col: getInputModalCursorCol(state.inputModal, renderCtx) };
  } else if (state.selector) {
    overlay = selectorComponent.render(state.selector, renderCtx);
  }

  // The screen keeps at least a few rows; a tall overlay is cut from its top.
  const room = Math.max(6, rows - overlay.length);
  const drawn = view
    ? view.render(renderCtx.width, overlay.length > 0 ? room : rows)
    : { lines: [], cursor: null };
  const lines = [...drawn.lines, ...overlay];
  const cursor = cursorInOverlay
    ? { row: drawn.lines.length + cursorInOverlay.row, col: cursorInOverlay.col }
    : overlay.length > 0
      ? null
      : drawn.cursor;
  return {
    committed: state.committedLines,
    live: [],
    cursor: null,
    scrollOffset: state.chatScrollOffset,
    screen: { lines, cursor },
  };
}
