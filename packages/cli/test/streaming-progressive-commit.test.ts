import { createComposerState, PiTuiRenderer, type RenderCtx } from "@rylow/tui";
import { describe, expect, it } from "vitest";
import { createVirtualTerm } from "../../tui/test/helpers/virtual-term.js";
import { buildFrame, reduceEvent } from "../src/interactive/reducer.js";
import type { InteractiveState } from "../src/interactive/types.js";

describe("P05-T03: Progressive commit during streaming", () => {
  it("streams 200 numbered lines in 10-character deltas at rows=24 without duplicating lines", async () => {
    const { out, flush } = createVirtualTerm(80, 24);
    const renderer = new PiTuiRenderer(
      {
        unicode: "full",
        colorDepth: 24,
        synchronizedOutput: false,
        kittyKeyboard: false,
        bracketedPaste: false,
        hyperlinks: false,
      },
      { stdout: out, cols: 80, rows: 24 },
    );
    renderer.start();

    const renderCtx: RenderCtx = {
      width: 80,
      rows: 24,
      caps: renderer.caps,
      theme: renderer.getResolver().getTheme(),
    };

    const state: InteractiveState = {
      workspaceRoot: ".",
      sessionId: "test-sess",
      session: { sessionId: "test-sess" } as unknown as InteractiveState["session"],
      model: "mock-model",
      mode: "auto",
      isRunning: true,
      queuedPrompts: [],
      shouldQuit: false,
      committedLines: [],
      activeToolCards: new Map(),
      currentAssistantStreaming: "",
      composer: createComposerState(),
      approvalPrompt: null,
      status: { model: "mock-model", mode: "auto" },
      costUsd: 0,
      totalTokens: 0,
    };

    // Build 200 numbered lines separated by paragraph breaks \n\n
    let fullText = "";
    for (let i = 1; i <= 200; i++) {
      fullText += `Line ${i}\n\n`;
    }

    // Stream in 10-character deltas
    for (let offset = 0; offset < fullText.length; offset += 10) {
      const delta = fullText.slice(offset, offset + 10);
      reduceEvent(
        state,
        {
          v: 1,
          id: `d-${offset}`,
          ts: new Date().toISOString(),
          session: "test-sess",
          agent: "main",
          type: "assistant.delta",
          data: { textDelta: delta },
        },
        renderCtx,
      );
      const frame = buildFrame(state, renderCtx);
      renderer.render(frame);
      await flush();
    }

    // Finish streaming
    reduceEvent(
      state,
      {
        v: 1,
        id: "msg-end",
        ts: new Date().toISOString(),
        session: "test-sess",
        agent: "main",
        type: "assistant.message",
        data: {
          role: "assistant",
          content: [{ type: "text", text: fullText.trim() }],
        },
      },
      renderCtx,
    );
    const finalFrame = buildFrame(state, renderCtx);
    renderer.render(finalFrame);
    await flush();

    // Verify all 200 lines were committed and each appears exactly once
    const committedText = state.committedLines.map((l) => l.map((s) => s.text).join("")).join("\n");
    for (let i = 1; i <= 200; i++) {
      const matches = committedText.match(new RegExp(`\\bLine ${i}\\b`, "g"));
      expect(matches?.length).toBe(1);
    }

    renderer.stop();
  });
});
