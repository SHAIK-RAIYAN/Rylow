import type { InputEvent, Line } from "../renderer/interface.js";
import type { Component, RenderCtx } from "./types.js";
import { getNextGraphemeOffset, getPreviousGraphemeOffset, stringWidth } from "./utils.js";

export interface InputModalState {
  title: string;
  buffer: string;
  cursor: number;
  placeholder?: string | undefined;
  masked?: boolean | undefined;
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
  };
}

export const inputModalComponent: Component<InputModalState> = {
  id: "input-modal",
  render(state: InputModalState, ctx?: RenderCtx): Line[] {
    const width = Math.max(ctx?.width || 80, 20);
    const boxWidth = Math.min(width, 100);
    const innerWidth = Math.max(10, boxWidth - 4);
    const isAscii = ctx?.caps?.unicode === "ascii";

    const cornerTL = isAscii ? "+" : "╭";
    const cornerTR = isAscii ? "+" : "╮";
    const cornerBL = isAscii ? "+" : "╰";
    const cornerBR = isAscii ? "+" : "╯";
    const borderH = isAscii ? "-" : "─";
    const borderV = isAscii ? "|" : "│";
    const cursorChar = isAscii ? "_" : "▏";

    // Top border with title: ╭─ [Title] ────────╮
    const titleTag = ` [${state.title}] `;
    const leftDashes = borderH.repeat(2);
    const rightDashes = borderH.repeat(Math.max(0, boxWidth - 2 - 2 - stringWidth(titleTag)));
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
    let displayText = state.buffer;
    if (state.masked) {
      displayText = "•".repeat(state.buffer.length);
    }

    if (!displayText) {
      const promptContentWidth =
        prefixWidth + stringWidth(cursorChar) + stringWidth(state.placeholder || "");
      const padding = " ".repeat(Math.max(0, innerWidth - promptContentWidth));
      result.push([
        { text: `${borderV} `, style: "border" },
        { text: prefix, style: "prompt.symbol" },
        { text: cursorChar, style: "prompt.cursor" },
        { text: state.placeholder || "", style: "prompt.placeholder" },
        { text: padding },
        { text: ` ${borderV}`, style: "border" },
      ]);
    } else {
      const before = displayText.slice(0, state.cursor);
      const after = displayText.slice(state.cursor);
      const usedWidth =
        prefixWidth + stringWidth(before) + stringWidth(cursorChar) + stringWidth(after);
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
    }

    // Hint row: │ Press Enter to confirm · Esc to cancel │
    const hint = "Press Enter to confirm · Esc to cancel";
    const hintPadding = " ".repeat(Math.max(0, innerWidth - stringWidth(hint)));
    result.push([
      { text: `${borderV} `, style: "border" },
      { text: hint, style: "text.subtle" },
      { text: hintPadding },
      { text: ` ${borderV}`, style: "border" },
    ]);

    // Bottom border: ╰────────────╯
    const bottomBar = borderH.repeat(boxWidth - 2);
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
