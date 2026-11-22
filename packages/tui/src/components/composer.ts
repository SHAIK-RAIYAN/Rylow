import type { InputEvent, Line } from "../renderer/interface.js";
import type { Component, RenderCtx } from "./types.js";

export interface ComposerState {
  buffer: string;
  cursor: number;
  history: string[];
  historyIndex: number;
  placeholder?: string | undefined;
  promptSymbol?: string | undefined;
}

export function createComposerState(placeholder = "Ask Rylow or type /help..."): ComposerState {
  return {
    buffer: "",
    cursor: 0,
    history: [],
    historyIndex: -1,
    placeholder,
    promptSymbol: "> ",
  };
}

export const composerComponent: Component<ComposerState> = {
  id: "composer",
  render(state: ComposerState, ctx?: RenderCtx): Line[] {
    const symbol = state.promptSymbol || "> ";
    const width = Math.max(ctx?.width || 80, 20);
    const boxWidth = Math.min(width, 100);
    const innerWidth = Math.max(10, boxWidth - 4); // 2 borders + 2 paddings

    if (ctx?.density === "compact") {
      if (!state.buffer) {
        return [
          [
            { text: symbol, style: "prompt.symbol" },
            { text: "▏", style: "prompt.cursor" },
            { text: state.placeholder || "", style: "prompt.placeholder" },
          ],
        ];
      }
      const lines = state.buffer.split("\n");
      const result: Line[] = [];
      let charCount = 0;
      for (let i = 0; i < lines.length; i++) {
        const lineText = lines[i] ?? "";
        const lineLen = lineText.length;
        const isCursorLine =
          state.cursor >= charCount &&
          (state.cursor <= charCount + lineLen || i === lines.length - 1);
        const prefix = i === 0 ? symbol : "  ";
        if (isCursorLine) {
          const offset = Math.min(Math.max(0, state.cursor - charCount), lineLen);
          const before = lineText.slice(0, offset);
          const cursorChar = lineText.charAt(offset) || " ";
          const after = lineText.slice(offset + 1);
          result.push([
            { text: prefix, style: "prompt.symbol" },
            { text: before, style: "prompt.text" },
            { text: cursorChar, style: "prompt.cursor" },
            { text: after, style: "prompt.text" },
          ]);
        } else {
          result.push([
            { text: prefix, style: "prompt.symbol" },
            { text: lineText, style: "prompt.text" },
          ]);
        }
        charCount += lineLen + 1;
      }
      return result;
    }

    // Bordered Box rendering
    const topBar = "─".repeat(boxWidth - 2);
    const bottomBar = "─".repeat(boxWidth - 2);

    const result: Line[] = [
      [
        { text: "╭", style: "border" },
        { text: topBar, style: "border" },
        { text: "╮", style: "border" },
      ],
    ];

    if (!state.buffer) {
      const promptContent = `${symbol}▏${state.placeholder || ""}`;
      const padding = " ".repeat(Math.max(0, innerWidth - promptContent.length + 1));
      result.push([
        { text: "│ ", style: "border" },
        { text: symbol, style: "prompt.symbol" },
        { text: "▏", style: "prompt.cursor" },
        { text: state.placeholder || "", style: "prompt.placeholder" },
        { text: padding },
        { text: " │", style: "border" },
      ]);
    } else {
      const lines = state.buffer.split("\n");
      let charCount = 0;
      for (let i = 0; i < lines.length; i++) {
        const lineText = lines[i] ?? "";
        const lineLen = lineText.length;
        const isCursorLine =
          state.cursor >= charCount &&
          (state.cursor <= charCount + lineLen || i === lines.length - 1);
        const prefix = i === 0 ? symbol : "  ";

        if (isCursorLine) {
          const offset = Math.min(Math.max(0, state.cursor - charCount), lineLen);
          const before = lineText.slice(0, offset);
          const cursorChar = lineText.charAt(offset) || " ";
          const after = lineText.slice(offset + 1);
          const usedLen = prefix.length + before.length + 1 + after.length;
          const padding = " ".repeat(Math.max(0, innerWidth - usedLen));

          result.push([
            { text: "│ ", style: "border" },
            { text: prefix, style: "prompt.symbol" },
            { text: before, style: "prompt.text" },
            { text: cursorChar, style: "prompt.cursor" },
            { text: after, style: "prompt.text" },
            { text: padding },
            { text: " │", style: "border" },
          ]);
        } else {
          const usedLen = prefix.length + lineLen;
          const padding = " ".repeat(Math.max(0, innerWidth - usedLen));
          result.push([
            { text: "│ ", style: "border" },
            { text: prefix, style: "prompt.symbol" },
            { text: lineText, style: "prompt.text" },
            { text: padding },
            { text: " │", style: "border" },
          ]);
        }
        charCount += lineLen + 1;
      }
    }

    result.push([
      { text: "╰", style: "border" },
      { text: bottomBar, style: "border" },
      { text: "╯", style: "border" },
    ]);

    return result;
  },

  handleInput(ev: InputEvent, state: ComposerState): string | null {
    if (ev.type === "paste") {
      state.buffer =
        state.buffer.slice(0, state.cursor) + ev.text + state.buffer.slice(state.cursor);
      state.cursor += ev.text.length;
      return null;
    }

    if (ev.type !== "key" || ev.kind === "release") return null;

    if (ev.key === "enter") {
      if (ev.shift) {
        // Shift+Enter: newline
        state.buffer = `${state.buffer.slice(0, state.cursor)}\n${state.buffer.slice(state.cursor)}`;
        state.cursor++;
        return null;
      }
      const submitted = state.buffer;
      if (submitted.trim()) {
        state.history.push(submitted);
      }
      state.buffer = "";
      state.cursor = 0;
      state.historyIndex = -1;
      return submitted;
    }

    if (ev.key === "backspace") {
      if (state.cursor > 0) {
        state.buffer = state.buffer.slice(0, state.cursor - 1) + state.buffer.slice(state.cursor);
        state.cursor--;
      }
      return null;
    }

    if (ev.key === "left") {
      if (state.cursor > 0) state.cursor--;
      return null;
    }

    if (ev.key === "right") {
      if (state.cursor < state.buffer.length) state.cursor++;
      return null;
    }

    if (ev.key === "home") {
      state.cursor = 0;
      return null;
    }

    if (ev.key === "end") {
      state.cursor = state.buffer.length;
      return null;
    }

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
        state.buffer = "";
        state.cursor = 0;
        return null;
      }
      if (ev.text === "k") {
        state.buffer = state.buffer.slice(0, state.cursor);
        return null;
      }
    }

    if (ev.key === "up") {
      if (state.history.length > 0) {
        if (state.historyIndex === -1) {
          state.historyIndex = state.history.length - 1;
        } else if (state.historyIndex > 0) {
          state.historyIndex--;
        }
        state.buffer = state.history[state.historyIndex] ?? "";
        state.cursor = state.buffer.length;
      }
      return null;
    }

    if (ev.key === "down") {
      if (state.historyIndex !== -1) {
        if (state.historyIndex < state.history.length - 1) {
          state.historyIndex++;
          state.buffer = state.history[state.historyIndex] ?? "";
        } else {
          state.historyIndex = -1;
          state.buffer = "";
        }
        state.cursor = state.buffer.length;
      }
      return null;
    }

    if (ev.text) {
      state.buffer =
        state.buffer.slice(0, state.cursor) + ev.text + state.buffer.slice(state.cursor);
      state.cursor += ev.text.length;
    }

    return null;
  },
};
