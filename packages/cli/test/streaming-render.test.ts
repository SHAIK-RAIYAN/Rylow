import type { RylowEvent } from "@rylow/protocol";
import { createComposerState, PiTuiRenderer, type RenderCtx, rylowDarkTheme } from "@rylow/tui";
import { describe, expect, it } from "vitest";
import { createVirtualTerm, ttyCaps } from "../../tui/test/helpers/virtual-term.js";
import { buildFrame, lastCommittableBreak, reduceEvent } from "../src/interactive/reducer.js";
import type { InteractiveState } from "../src/interactive/types.js";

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

async function streamThroughTerminal(text: string, rows = 24, cols = 80) {
  const vt = createVirtualTerm(cols, rows);
  const caps = ttyCaps();
  const renderer = new PiTuiRenderer(caps, { stdout: vt.out, cols, rows });
  await renderer.start();
  const ctx: RenderCtx = { width: cols, rows, caps: renderer.caps, theme: rylowDarkTheme };
  const state = makeState();
  for (let i = 0; i < text.length; i += 10) {
    reduceEvent(state, ev("assistant.delta", { textDelta: text.slice(i, i + 10) }), ctx);
    renderer.render(buildFrame(state, ctx));
  }
  reduceEvent(state, ev("assistant.message", { content: [{ type: "text", text }] }), ctx);
  state.isRunning = false;
  renderer.render(buildFrame(state, ctx));
  await vt.flush();
  return { vt, state };
}

function numberedOccurrences(screen: string[]): string[] {
  return screen.flatMap((row) => row.match(/L\d{3}\b/g) ?? []);
}

describe("streaming replies are committed progressively (P05-T03)", () => {
  const expected = Array.from({ length: 200 }, (_, i) => `L${String(i).padStart(3, "0")}`);

  it("200 lines in one paragraph appear exactly once, in order", async () => {
    const text = expected.map((n) => `${n} text`).join("\n");
    const { vt } = await streamThroughTerminal(text);
    expect(numberedOccurrences(vt.screen())).toEqual(expected);
  });

  it("200 paragraphs appear exactly once, in order, and are committed while streaming", async () => {
    const text = expected.map((n) => `${n} text`).join("\n\n");
    const { vt, state } = await streamThroughTerminal(text);
    expect(numberedOccurrences(vt.screen())).toEqual(expected);
    // P12-T06: the reply has no per-message header at all.
    expect(vt.screen().filter((row) => row.includes("● rylow"))).toHaveLength(0);
    expect(state.currentAssistantStreaming).toBe("");
  });

  it("never commits a paragraph break inside an open code fence", () => {
    expect(lastCommittableBreak("a\n\n```\ncode\n\nmore")).toBe(1);
    expect(lastCommittableBreak("```\ncode\n\nmore")).toBe(-1);
    expect(lastCommittableBreak("```\ncode\n```\n\nafter")).toBe(12);
  });
});
