import type { RylowEvent } from "@rylow/protocol";
import { createComposerState, type RenderCtx, rylowDarkTheme } from "@rylow/tui";
import { describe, expect, it } from "vitest";
import {
  buildFrame,
  reduceEvent,
  TOOL_OUTPUT_TAIL_CHARS,
  toolOutputPreviewLines,
} from "../src/interactive/reducer.js";
import type { InteractiveState } from "../src/interactive/types.js";

const ctx: RenderCtx = {
  width: 80,
  rows: 24,
  theme: rylowDarkTheme,
  caps: {
    synchronizedOutput: false,
    kittyKeyboard: false,
    bracketedPaste: false,
    hyperlinks: false,
    colorDepth: 0,
    unicode: "full",
  },
};

function makeState(): InteractiveState {
  return {
    workspaceRoot: "/w",
    sessionId: "s",
    session: {} as InteractiveState["session"],
    model: "mock/echo",
    mode: "ask",
    isRunning: true,
    queuedPrompts: [],
    shouldQuit: false,
    committedLines: [],
    activeToolCards: new Map(),
    currentAssistantStreaming: "",
    composer: createComposerState(),
    approvalPrompt: null,
    status: { model: "mock/echo", mode: "ask" } as InteractiveState["status"],
    costUsd: 0,
    totalTokens: 0,
  };
}

const ev = (type: string, data: unknown) => ({ type, data }) as unknown as RylowEvent;

describe("tool card output preview (P05-T09)", () => {
  it("a running card shows its header plus the last 3 output lines, no span holds a newline", () => {
    const state = makeState();
    reduceEvent(
      state,
      ev("tool.proposed", { callId: "c1", name: "shell", args: {}, risk: "R1" }),
      ctx,
    );
    reduceEvent(state, ev("tool.started", { callId: "c1", name: "shell", args: {} }), ctx);
    const output = Array.from({ length: 50 }, (_, i) => `\x1b[32mline ${i}\x1b[0m`).join("\r\n");
    reduceEvent(
      state,
      ev("tool.output.delta", { callId: "c1", outputDelta: output, stream: "stdout" }),
      ctx,
    );

    const frame = buildFrame(state, ctx);
    const text = frame.live.map((l) => l.map((s) => s.text).join(""));
    const cardStart = text.findIndex((t) => t.includes("shell") || t.includes("Run"));
    expect(cardStart).toBeGreaterThanOrEqual(0);
    expect(text.slice(cardStart + 1, cardStart + 4)).toEqual([
      "   │ line 47",
      "   │ line 48",
      "   │ line 49",
    ]);
    for (const line of [...frame.live, ...frame.committed]) {
      for (const span of line) {
        for (const forbidden of ["\n", "\r", "\x1b"]) expect(span.text).not.toContain(forbidden);
      }
    }
  });

  it("keeps only the tail of long streamed output", () => {
    const state = makeState();
    reduceEvent(
      state,
      ev("tool.proposed", { callId: "c1", name: "shell", args: {}, risk: "R1" }),
      ctx,
    );
    for (let i = 0; i < 100; i++) {
      reduceEvent(
        state,
        ev("tool.output.delta", {
          callId: "c1",
          outputDelta: `${"x".repeat(99)}\n`,
          stream: "stdout",
        }),
        ctx,
      );
    }
    expect(state.activeToolCards.get("c1")?.outputPreview?.length).toBe(TOOL_OUTPUT_TAIL_CHARS);
  });

  it("strips escapes and control characters and drops blank lines", () => {
    expect(toolOutputPreviewLines("a\r\n\r\n\x1b]0;title\x07b\x07\n  \nc\x1b[2K\nd")).toEqual([
      "b",
      "c",
      "d",
    ]);
  });
});
