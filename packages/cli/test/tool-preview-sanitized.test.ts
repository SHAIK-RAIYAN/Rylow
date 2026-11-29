import type { SessionStore } from "@rylow/core";
import { type RenderContext, toolCardComponent } from "@rylow/tui";
import { describe, expect, it } from "vitest";
import { reduceEvent, toToolCardProps } from "../src/interactive/reducer.js";
import type { ActiveToolCard, InteractiveState } from "../src/interactive/types.js";

describe("Tool Output Preview Sanitization (P05-T09)", () => {
  const dummyCtx: RenderContext = {
    width: 80,
    rows: 24,
    caps: {
      isTTY: true,
      colorDepth: 24,
      synchronizedOutput: true,
      kittyKeyboard: true,
      bracketedPaste: true,
      hyperlinks: true,
      unicode: "full",
    },
    theme: {
      name: "test",
      tokens: {} as never,
    },
  };

  it("renders a card with 50 lines of output as header + 3 preview lines, and no span contains \\n", () => {
    const lines50 = Array.from({ length: 50 }, (_, i) => `Output line ${i + 1}`).join("\n");
    const card: ActiveToolCard = {
      callId: "call_1",
      name: "shell",
      args: { command: "test.sh" },
      status: "running",
      outputPreview: lines50,
    };

    const props = toToolCardProps(card);
    expect(props.outputPreview).toHaveLength(3);
    expect(props.outputPreview).toEqual(["Output line 48", "Output line 49", "Output line 50"]);

    const renderedLines = toolCardComponent.render(props, dummyCtx);

    // 1 header line + 3 preview lines = 4 lines
    expect(renderedLines).toHaveLength(4);

    // Verify absolutely no span contains \n
    for (const line of renderedLines) {
      for (const span of line) {
        expect(span.text).not.toContain("\n");
        expect(span.text).not.toContain("\r");
      }
    }
  });

  it("strips ANSI escape codes from output preview", () => {
    const ansiOutput = "Line 1\n\x1b[32mSuccess line 2\x1b[0m\n\x1b[1;31mError line 3\x1b[0m";
    const card: ActiveToolCard = {
      callId: "call_2",
      name: "shell",
      args: { command: "build" },
      status: "running",
      outputPreview: ansiOutput,
    };

    const props = toToolCardProps(card);
    expect(props.outputPreview).toEqual(["Line 1", "Success line 2", "Error line 3"]);
  });

  it("caps streamed output in reducer at 4 KB", () => {
    const state: InteractiveState = {
      workspaceRoot: ".",
      sessionId: "s1",
      session: { sessionId: "s1" } as unknown as SessionStore,
      model: "mock-model",
      mode: "auto",
      isRunning: true,
      queuedPrompts: [],
      shouldQuit: false,
      committedLines: [],
      activeToolCards: new Map([
        [
          "call_big",
          {
            callId: "call_big",
            name: "shell",
            args: {},
            status: "running",
          },
        ],
      ]),
      composer: { buffer: "", cursor: 0, history: [], historyIndex: -1, scrollOffset: 0 },
      approvalPrompt: null,
      status: { model: "m", mode: "auto" },
    };

    // Feed 5 KB of data in chunks
    const chunk1 = "A".repeat(3000);
    const chunk2 = "B".repeat(3000);

    reduceEvent(
      state,
      {
        v: 1,
        id: "evt1",
        ts: new Date().toISOString(),
        session: "s1",
        agent: "main",
        type: "tool.output.delta",
        data: {
          callId: "call_big",
          outputDelta: chunk1,
        },
      },
      dummyCtx,
    );

    reduceEvent(
      state,
      {
        v: 1,
        id: "evt2",
        ts: new Date().toISOString(),
        session: "s1",
        agent: "main",
        type: "tool.output.delta",
        data: {
          callId: "call_big",
          outputDelta: chunk2,
        },
      },
      dummyCtx,
    );

    const card = state.activeToolCards.get("call_big");
    expect(card?.outputPreview?.length).toBe(4096);
    expect(card?.outputPreview?.endsWith("B".repeat(3000))).toBe(true);
  });
});
