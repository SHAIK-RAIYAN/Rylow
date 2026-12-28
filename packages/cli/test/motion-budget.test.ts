import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelClient, NormalizedRequest, StreamEvent } from "@rylow/ai";
import type { RylowEvent } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InteractiveApp } from "../src/interactive/app.js";
import type { MotionDriver } from "../src/interactive/motion.js";
import type { InteractiveState } from "../src/interactive/types.js";

class IdleClient implements ModelClient {
  async *stream(req: NormalizedRequest): AsyncIterable<StreamEvent> {
    yield { type: "start", model: req.model.id };
  }
}

interface Probe {
  writes: number;
  bytes: number;
  data: string[];
}

const TRUECOLOR = { TERM: "xterm-256color", COLORTERM: "truecolor" };
const ESC = String.fromCharCode(27);
const flush = () => new Promise<void>((r) => setImmediate(r));

describe("motion budgets (UX2-M06)", () => {
  let tmpDir: string;
  let home: string;
  let app: InteractiveApp | undefined;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-motion-"));
    home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-motion-home-"));
    vi.stubEnv("RYLOW_HOME", home);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
  });

  afterEach(async () => {
    app?.exit(0);
    app = undefined;
    vi.useRealTimers();
    vi.unstubAllEnvs();
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
    await fs.rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  });

  async function make(env: Record<string, string> = {}, settings: object = {}) {
    if (Object.keys(settings).length > 0) {
      await fs.writeFile(path.join(home, "settings.json"), JSON.stringify(settings));
    }
    const probe: Probe = { writes: 0, bytes: 0, data: [] };
    const stdout = {
      write: (data: string) => {
        probe.writes += 1;
        probe.bytes += Buffer.byteLength(data);
        probe.data.push(data);
        return true;
      },
      columns: 100,
      rows: 30,
      isTTY: true,
    };
    app = new InteractiveApp({
      workspaceRoot: tmpDir,
      modelClient: new IdleClient(),
      model: "mock/echo",
      trusted: true,
      mode: "ask",
      io: {
        stdin: new EventEmitter() as unknown as NodeJS.ReadableStream,
        stdout: stdout as unknown as NodeJS.WritableStream,
        env: { ...TRUECOLOR, ...env },
      },
      plain: false,
      processEvents: new EventEmitter(),
    });
    await app.init();
    await flush();
    const a = app as unknown as {
      motion: MotionDriver;
      state: InteractiveState;
      startTicker(): void;
      stopTicker(): void;
      now(): number;
      scheduleRender(): void;
    };
    probe.writes = 0;
    probe.bytes = 0;
    probe.data = [];
    return { app, a, probe };
  }

  /** A turn is running: the same state runTurn sets up, without a model. */
  function beginTurn(a: Awaited<ReturnType<typeof make>>["a"]) {
    a.state.isRunning = true;
    a.state.turnStartedAt = a.now();
    a.state.pausedMs = 0;
    a.startTicker();
    a.scheduleRender();
  }

  async function advance(ms: number, step: number) {
    for (let t = 0; t < ms; t += step) {
      await vi.advanceTimersByTimeAsync(step);
      await flush();
    }
  }

  it("idle: zero timers armed and zero bytes written", async () => {
    const { a, probe } = await make();
    // The wordmark draws itself once at start (300 ms); after that nothing runs.
    await advance(400, 40);
    expect(a.motion.clock.armed).toBe(false);
    expect(a.motion.clock.size).toBe(0);
    probe.writes = 0;
    probe.bytes = 0;
    probe.data = [];
    await advance(30_000, 1000);
    expect(probe.writes).toBe(0);
    expect(probe.bytes).toBe(0);
    expect(a.motion.clock.armed).toBe(false);
  });

  it("a 10 s working turn stays within the byte and write budgets, then goes quiet", async () => {
    const { a, probe } = await make();
    beginTurn(a);
    await flush();
    probe.writes = 0;
    probe.bytes = 0;
    probe.data = [];

    await advance(10_000, 20);
    const bytesPerSec = probe.bytes / 10;
    const writesPerSec = probe.writes / 10;
    if (process.env.MOTION_REPORT) {
      console.log(
        `working 10s: ${bytesPerSec} B/s, ${writesPerSec} writes/s, frames ${a.motion.frames}`,
      );
    }
    // Spinner + shimmer + 1 Hz timer: at most 4 KB/s, at most one write per clock tick.
    expect(bytesPerSec).toBeLessThanOrEqual(4096);
    expect(writesPerSec).toBeLessThanOrEqual(13);
    expect(writesPerSec).toBeGreaterThan(8);
    // Animation frames address rows; none clears the whole screen.
    expect(probe.data.some((d) => d.includes("\x1b[2J"))).toBe(false);
    // One wake-up renders once.
    expect(a.motion.frames).toBeLessThanOrEqual(130);

    a.state.isRunning = false;
    a.stopTicker();
    a.scheduleRender();
    await flush();
    probe.writes = 0;
    probe.bytes = 0;
    await advance(10_000, 1000);
    expect(probe.bytes).toBe(0);
    expect(a.motion.clock.armed).toBe(false);
  });

  it("an animation frame writes only the changed rows (small, no repaint)", async () => {
    const { a, probe } = await make();
    beginTurn(a);
    await advance(400, 20);
    probe.data = [];
    await advance(800, 20);
    expect(probe.data.length).toBeGreaterThan(5);
    // The row really animates: braille spinner frames and truecolor shimmer steps.
    const all = probe.data.join("");
    expect(new Set(all.match(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/g)).size).toBeGreaterThan(3);
    expect(all).toContain("38;2;");
    for (const frame of probe.data) {
      // sync wrapper + a row or two; far below a screen of 100 x 30.
      expect(Buffer.byteLength(frame)).toBeLessThan(900);
      expect(frame.match(new RegExp(`${ESC}\\[\\d+;1H`, "g"))?.length ?? 0).toBeLessThanOrEqual(3);
    }
  });

  it("frame compute stays under 2 ms", async () => {
    const { app: ap, a } = await make();
    beginTurn(a);
    await advance(200, 20);
    const render = () => ap.render();
    for (let i = 0; i < 30; i++) render();
    const t0 = process.hrtime.bigint();
    const n = 200;
    for (let i = 0; i < n; i++) {
      a.state.tick = (a.state.tick ?? 0) + 1;
      ap.renderContext().tick = a.state.tick;
      render();
    }
    const ms = Number(process.hrtime.bigint() - t0) / 1e6 / n;
    if (process.env.MOTION_REPORT) console.log(`frame compute: ${ms.toFixed(3)} ms`);
    expect(ms).toBeLessThan(2);
  });

  it("over SSH (reduced): only the 1 Hz timer moves, within 1.5 KB/s", async () => {
    const { a, probe } = await make({ SSH_CONNECTION: "1.2.3.4 1 5.6.7.8 22" });
    expect(a.motion.getProfile().mode).toBe("reduced");
    beginTurn(a);
    await flush();
    expect(a.motion.clock.has("working")).toBe(false);
    expect(a.motion.clock.has("elapsed")).toBe(true);
    probe.writes = 0;
    probe.bytes = 0;
    await advance(10_000, 100);
    if (process.env.MOTION_REPORT) {
      console.log(`ssh reduced 10s: ${probe.bytes / 10} B/s, ${probe.writes} writes`);
    }
    expect(probe.bytes / 10).toBeLessThanOrEqual(1536);
    // The timer counted: roughly one write a second.
    expect(probe.writes).toBeGreaterThanOrEqual(8);
    expect(probe.writes).toBeLessThanOrEqual(12);
  });

  it("ui.motion off: no spinner, shimmer or stream pacing, but the timer still counts", async () => {
    const { a, probe } = await make({}, { ui: { motion: "off" } });
    expect(a.motion.getProfile()).toMatchObject({ mode: "off", spinner: "none" });
    beginTurn(a);
    expect(a.motion.clock.has("working")).toBe(false);
    await flush();
    probe.writes = 0;
    await advance(5000, 100);
    expect(probe.writes).toBeGreaterThanOrEqual(4);
    expect(probe.writes).toBeLessThanOrEqual(6);
    expect(a.state.tick ?? 0).toBe(0);
  });

  it("pauses while waiting for approval and while the terminal is blurred", async () => {
    const { a, probe } = await make();
    beginTurn(a);
    await advance(400, 20);
    expect(a.motion.clock.armed).toBe(true);

    a.motion.setFocused(false);
    expect(a.motion.clock.armed).toBe(false);
    probe.writes = 0;
    await advance(3000, 500);
    expect(probe.writes).toBe(0);
    a.motion.setFocused(true);
    expect(a.motion.clock.armed).toBe(true);

    a.state.approvalPrompt = {
      callId: "c1",
      name: "shell",
      args: { command: "ls" },
      risk: "R1",
      resolve: () => undefined,
    } as unknown as InteractiveState["approvalPrompt"];
    (app as InteractiveApp).render();
    expect(a.motion.clock.armed).toBe(false);
    probe.writes = 0;
    await advance(3000, 500);
    expect(probe.writes).toBe(0);
    a.state.approvalPrompt = null;
    (app as InteractiveApp).render();
    expect(a.motion.clock.armed).toBe(true);
  });

  it("paced streaming shows no more than 250 ms of lag and flushes at the end", async () => {
    const { a } = await make();
    beginTurn(a);
    const applied: string[] = [];
    const apply = (e: RylowEvent) => {
      if (e.type === "assistant.delta") applied.push(e.data.textDelta);
    };
    const delta = (t: string) =>
      ({
        type: "assistant.delta",
        data: { textDelta: t },
      }) as unknown as RylowEvent;
    // A model streaming 100 chars / 30 ms for a while.
    let fed = "";
    for (let i = 0; i < 40; i++) {
      const piece = `${"x".repeat(20)}${i % 3 === 0 ? "\n" : ""}`;
      fed += piece;
      a.motion.route(delta(piece), apply);
      await advance(30, 10);
    }
    // At most ~250 ms (about 8 pieces) behind at any moment.
    const shownLen = applied.join("").length;
    expect(fed.length - shownLen).toBeLessThanOrEqual((fed.length / 40) * 9);
    a.motion.flushStream();
    expect(applied.join("")).toBe(fed);
    expect(a.motion.streamPending).toBe(false);
    expect(a.motion.clock.has("stream")).toBe(false);
  });

  it("reduced motion shows the first text at once and coalesces the rest", async () => {
    const { a } = await make({}, { ui: { motion: "reduced" } });
    beginTurn(a);
    const applied: string[] = [];
    const apply = (e: RylowEvent) => {
      if (e.type === "assistant.delta") applied.push(e.data.textDelta);
    };
    for (const t of ["a", "b", "c"]) {
      a.motion.route(
        { type: "assistant.delta", data: { textDelta: t } } as unknown as RylowEvent,
        apply,
      );
    }
    // The first chunk is never held; what follows arrives in one coalesced update.
    expect(applied).toEqual(["a"]);
    await advance(40, 10);
    expect(applied).toEqual(["a", "bc"]);
  });

  it("the first streamed text shows at once, not on the next tick (UX5-P02)", async () => {
    const { a } = await make();
    beginTurn(a);
    const applied: string[] = [];
    const apply = (e: RylowEvent) => {
      if (e.type === "assistant.delta") applied.push(e.data.textDelta);
    };
    a.motion.route(
      { type: "assistant.delta", data: { textDelta: "Hel" } } as unknown as RylowEvent,
      apply,
    );
    expect(applied).toEqual(["Hel"]);
    a.motion.route(
      { type: "assistant.delta", data: { textDelta: "lo" } } as unknown as RylowEvent,
      apply,
    );
    // Later text is paced: it arrives on the next tick, half-written line or not.
    expect(applied).toEqual(["Hel"]);
    await advance(40, 10);
    expect(applied).toEqual(["Hel", "lo"]);
  });

  it("a non-delta event flushes pending text first, keeping order", async () => {
    const { a } = await make();
    beginTurn(a);
    const seen: string[] = [];
    const apply = (e: RylowEvent) =>
      seen.push(e.type === "assistant.delta" ? e.data.textDelta : e.type);
    a.motion.route(
      { type: "assistant.delta", data: { textDelta: "hello" } } as unknown as RylowEvent,
      apply,
    );
    a.motion.route(
      { type: "assistant.message", data: { content: [] } } as unknown as RylowEvent,
      apply,
    );
    expect(seen).toEqual(["hello", "assistant.message"]);
  });
});
