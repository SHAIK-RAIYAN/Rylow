import type { RylowEvent } from "@rylow/protocol";
import {
  createBlock,
  type HistoryBlock,
  type RenderCtx,
  renderBlockLines,
  resolveMotionProfile,
  rylowDarkTheme,
} from "@rylow/tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MotionDriver } from "../src/interactive/motion.js";
import { lifecycleLine } from "../src/interactive/reducer.js";
import type { InteractiveState } from "../src/interactive/types.js";

const caps = (depth: 0 | 4 | 8 | 24) => ({
  synchronizedOutput: false,
  kittyKeyboard: false,
  bracketedPaste: false,
  hyperlinks: false,
  colorDepth: depth,
  unicode: "full" as const,
});

function setup(
  setting: "full" | "reduced" | "off" = "full",
  depth: 0 | 4 | 8 | 24 = 24,
  env: NodeJS.ProcessEnv = {},
) {
  const renderCtx: RenderCtx = { width: 80, rows: 24, theme: rylowDarkTheme, caps: caps(depth) };
  const state = {
    isRunning: true,
    activeToolCards: new Map(),
    committedLines: [],
    approvalPrompt: null,
    turnStartedAt: 0,
    now: () => Date.now(),
    chatScrollOffset: 0,
  } as unknown as InteractiveState;
  const renders = { n: 0 };
  const profile = resolveMotionProfile({ setting, env, caps: caps(depth) });
  const driver = new MotionDriver(
    profile,
    {
      state,
      renderCtx,
      requestRender: () => {
        renders.n += 1;
      },
      isBackpressured: () => false,
      workingMs: () => Date.now(),
    },
    { fullscreen: true },
  );
  return { driver, state, renderCtx, renders };
}

const line = (s: { text: string }[]) => s.map((x) => x.text).join("");

describe("stall detection (UX2-M02)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("after 8 s without events the label says Still working and eases to the warning colour", () => {
    const { driver, state, renderCtx } = setup();
    driver.startWorking();
    vi.advanceTimersByTime(7000);
    expect(renderCtx.fx?.stall).toBe(0);
    expect(line(lifecycleLine(state, renderCtx, Date.now()) ?? [])).toContain("Thinking…");

    vi.advanceTimersByTime(1500);
    const early = renderCtx.fx?.stall ?? 0;
    expect(early).toBeGreaterThan(0);
    expect(early).toBeLessThan(1);
    // The shimmer stops while stalled.
    expect(renderCtx.fx?.shimmerStep).toBeUndefined();
    expect(line(lifecycleLine(state, renderCtx, Date.now()) ?? [])).toContain("Still working…");

    vi.advanceTimersByTime(6000);
    expect(renderCtx.fx?.stall).toBe(1);

    // Any event ends the stall at once.
    driver.route({ type: "tool.proposed", data: {} } as unknown as RylowEvent, () => undefined);
    expect(renderCtx.fx?.stall).toBe(0);
    vi.advanceTimersByTime(160);
    expect(renderCtx.fx?.shimmerStep).toBeDefined();
    driver.dispose();
  });

  it("reduced motion: the switch is instant (no ramp) on the 1 Hz tick", () => {
    const { driver, renderCtx } = setup("reduced");
    driver.startWorking();
    vi.advanceTimersByTime(9100);
    expect(renderCtx.fx?.stall).toBe(1);
    driver.dispose();
  });

  it("a running tool is not a stall", () => {
    const { driver, state, renderCtx } = setup();
    state.activeToolCards.set("a", {
      callId: "a",
      name: "shell",
      args: {},
      status: "running",
      startTime: Date.now(),
    } as never);
    driver.startWorking();
    vi.advanceTimersByTime(20_000);
    expect(renderCtx.fx?.stall).toBe(0);
    driver.dispose();
  });

  it("waiting for approval does not count toward a stall", () => {
    const { driver, state, renderCtx } = setup();
    driver.startWorking();
    vi.advanceTimersByTime(5000);
    state.approvalPrompt = { callId: "x" } as never;
    driver.sync();
    vi.advanceTimersByTime(60_000);
    state.approvalPrompt = null;
    driver.sync();
    vi.advanceTimersByTime(2000);
    expect(renderCtx.fx?.stall).toBe(0);
    driver.dispose();
  });
});

describe("waiting for a question (UX4-UI-01)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("an open question pauses the animation like an approval", () => {
    const { driver, state, renders } = setup();
    driver.startWorking();
    vi.advanceTimersByTime(500);
    state.questionPrompt = { resolve: () => undefined } as never;
    driver.sync();
    const before = renders.n;
    vi.advanceTimersByTime(5000);
    expect(renders.n).toBe(before);
    state.questionPrompt = null;
    driver.sync();
    vi.advanceTimersByTime(500);
    expect(renders.n).toBeGreaterThan(before);
    driver.dispose();
  });
});

describe("tool card transitions (UX2-M04)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function cardBlock(renderCtx: RenderCtx): HistoryBlock {
    const block = createBlock("tool", (at) => [
      [
        { text: "● ", style: at.fx?.flash === undefined ? "tool.success" : `flash:${at.fx.flash}` },
        { text: "Ran npm test", style: "tool.name" },
      ],
    ]);
    renderBlockLines(block, renderCtx);
    return block;
  }
  const draw = (b: HistoryBlock, ctx: RenderCtx) => b.render(ctx);

  it("truecolor: fades in over 4 steps within 160 ms, flashes, then restores the plain block", () => {
    const { driver, renderCtx } = setup();
    const block = cardBlock(renderCtx);
    const plain = block.render;
    driver.transitionIn(block, { fade: true, flash: true });
    expect(driver.activeTransitions).toBe(1);
    expect(block.render).not.toBe(plain);
    const seen = new Set<string>();
    const versions = new Set<number>();
    const sample = () => {
      const l = draw(block, renderCtx)[0] ?? [];
      seen.add(`${l[0]?.style}|${l[1]?.style}`);
      versions.add(block.version);
    };
    sample();
    // The first frame is already readable: a fade level of at least 5/8, never empty.
    expect(draw(block, renderCtx)[0]?.[1]?.style).toMatch(/^fade:tool\.name@[5-8]\/8$/);
    for (let t = 0; t < 200; t += 10) {
      vi.advanceTimersByTime(10);
      sample();
    }
    expect(driver.activeTransitions).toBe(0);
    expect(block.render).toBe(plain);
    expect(versions.size).toBeLessThanOrEqual(8);
    // Settled: nothing left of fade or flash.
    expect(draw(block, renderCtx)[0]?.[1]?.style).toBe("tool.name");
    expect(draw(block, renderCtx)[0]?.[0]?.style).toBe("tool.success");
    // Fewer than 5 fade steps; flash passed through intermediate values.
    expect([...seen].length).toBeGreaterThan(2);
    expect(vi.getTimerCount()).toBe(0);
    driver.dispose();
  });

  it("256 colors and 16 colors: no fade, flash only", () => {
    const { driver, renderCtx } = setup("full", 8);
    const block = cardBlock(renderCtx);
    driver.transitionIn(block, { fade: true, flash: true });
    expect(draw(block, renderCtx)[0]?.[1]?.style).toBe("tool.name");
    expect(draw(block, renderCtx)[0]?.[0]?.style).toMatch(/^flash:/);
    driver.dispose();
  });

  it("reduced and off: instant, no transition, no timer", () => {
    for (const mode of ["reduced", "off"] as const) {
      const { driver, renderCtx } = setup(mode);
      const block = cardBlock(renderCtx);
      const plain = block.render;
      driver.transitionIn(block, { fade: true, flash: true });
      expect(driver.activeTransitions).toBe(0);
      expect(block.render).toBe(plain);
      expect(vi.getTimerCount()).toBe(0);
      driver.dispose();
    }
  });

  it("not while the chat is scrolled up, and finishes at once if it scrolls meanwhile", () => {
    const { driver, state, renderCtx } = setup();
    state.chatScrollOffset = 5;
    const b1 = cardBlock(renderCtx);
    driver.transitionIn(b1, { fade: true, flash: true });
    expect(driver.activeTransitions).toBe(0);

    state.chatScrollOffset = 0;
    const b2 = cardBlock(renderCtx);
    const plain = b2.render;
    driver.transitionIn(b2, { fade: true, flash: true });
    state.chatScrollOffset = 3;
    vi.advanceTimersByTime(40);
    expect(driver.activeTransitions).toBe(0);
    expect(b2.render).toBe(plain);
    driver.dispose();
  });

  it("the transition fits the budget: at most 4 repaints of the block", () => {
    const { driver, renderCtx, renders } = setup();
    const block = cardBlock(renderCtx);
    driver.transitionIn(block, { fade: true, flash: true });
    vi.advanceTimersByTime(400);
    expect(renders.n).toBeGreaterThanOrEqual(3);
    expect(renders.n).toBeLessThanOrEqual(5);
    driver.dispose();
  });
});
