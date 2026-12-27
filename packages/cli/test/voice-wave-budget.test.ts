import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  createWave,
  decodeInput,
  getTheme,
  type RenderCtx,
  renderVoiceWave,
  waveFeed,
} from "@rylow/tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InteractiveApp } from "../src/interactive/app.js";
import { createDefaultToolRegistry } from "../src/interactive/tools.js";
import { loadVoice, resetVoiceLoaderForTests } from "../src/runtime/voice-loader.js";
import { ScriptedClient } from "./helpers/app-harness.js";
import { fakeVoice, readyStatus } from "./helpers/voice-fakes.js";

interface Probe {
  writes: number;
  bytes: number;
}

const TRUECOLOR = { TERM: "xterm-256color", COLORTERM: "truecolor" };
const flush = () => new Promise<void>((r) => setImmediate(r));

/** A scripted speech-like loudness (0..1): phrases of syllable bursts with pauses between them. */
function speech(ms: number): number {
  const phrase = ms % 2200;
  if (phrase > 1500) return 0.02;
  const syllable = Math.abs(Math.sin((2 * Math.PI * ms) / 260));
  const body = 0.45 + 0.4 * Math.abs(Math.sin((2 * Math.PI * ms) / 1100));
  return Math.min(1, syllable * body + 0.04);
}

describe("voice wave budgets (UX2-V13)", () => {
  let tmp: string;
  let home: string;
  let app: InteractiveApp | undefined;

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-wave-"));
    home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-wave-home-"));
    vi.stubEnv("RYLOW_HOME", home);
    resetVoiceLoaderForTests();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
  });

  afterEach(async () => {
    app?.exit(0);
    app = undefined;
    vi.useRealTimers();
    resetVoiceLoaderForTests();
    vi.unstubAllEnvs();
    await fs.rm(tmp, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
    await fs.rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  });

  async function boot(env: Record<string, string> = {}) {
    await fs.writeFile(
      path.join(home, "settings.json"),
      JSON.stringify({ voice: { enabled: true, holdToTalk: false } }),
    );
    const fv = fakeVoice(readyStatus());
    void loadVoice(async () => fv.module);
    const probe: Probe = { writes: 0, bytes: 0 };
    const stdout = {
      write: (data: string) => {
        probe.writes += 1;
        probe.bytes += Buffer.byteLength(data);
        return true;
      },
      columns: 100,
      rows: 30,
      isTTY: true,
    };
    const a = new InteractiveApp({
      workspaceRoot: tmp,
      modelClient: new ScriptedClient([{ text: "ok" }]),
      model: "mock/echo",
      toolRegistry: createDefaultToolRegistry(),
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
    app = a;
    await a.init();
    await flush();
    const send = (bytes: string) => {
      for (const ev of decodeInput(bytes)) a.handleInput(ev);
    };
    const internals = a as unknown as {
      motion: import("../src/interactive/motion.js").MotionDriver;
    };
    return { a, fv, send, probe, motion: internals.motion };
  }

  async function advance(ms: number, step: number, each?: (t: number) => void) {
    for (let t = 0; t < ms; t += step) {
      each?.(t);
      await vi.advanceTimersByTimeAsync(step);
      await flush();
    }
  }

  async function listen(env: Record<string, string>) {
    const rig = await boot(env);
    rig.send("\x00"); // Ctrl+Space
    await vi.advanceTimersByTimeAsync(50);
    await flush();
    const session = rig.fv.sessions[0];
    if (!session) throw new Error("no session");
    return { ...rig, session };
  }

  it("full motion, 100x30 truecolor: 5 s of speech stays within the frame, byte and compute budgets", async () => {
    const { a, session, probe, motion, fv } = await listen({});
    expect(a.getState().voice?.wave?.mode).toBe("full");
    await advance(400, 33); // the wave grows
    probe.writes = 0;
    probe.bytes = 0;
    const frames0 = motion.frames;
    // 20 Hz level stream, like the engine.
    await advance(5000, 50, (t) => session.emit("level", speech(t)));
    const bytesPerSec = probe.bytes / 5;
    const framesPerSec = (motion.frames - frames0) / 5;
    const writesPerSec = probe.writes / 5;
    if (process.env.MOTION_REPORT) {
      console.log(
        `wave 5s: ${Math.round(bytesPerSec)} B/s, ${framesPerSec} frames/s, ${writesPerSec} writes/s`,
      );
    }
    expect(framesPerSec).toBeLessThanOrEqual(30);
    // Smooth locally: most of the 30 fps target is drawn while speaking.
    expect(framesPerSec).toBeGreaterThanOrEqual(24);
    expect(bytesPerSec).toBeLessThanOrEqual(32 * 1024);
    expect(writesPerSec).toBeLessThanOrEqual(30);

    // Release: finalizing, then the final text lands, the wave collapses and everything stops.
    const s = fv.sessions[0];
    if (!s) throw new Error("no session");
    s.finalText = "list the failing tests";
    send(a, "\x00");
    await advance(1000, 33);
    expect(a.getState().voice?.wave).toBeUndefined();
    expect(a.getState().composer.buffer).toBe("list the failing tests");
    expect(motion.clock.has("voice")).toBe(false);
    expect(motion.clock.armed).toBe(false);
    expect(motion.clock.size).toBe(0);
    probe.bytes = 0;
    await advance(3000, 500);
    expect(probe.bytes).toBe(0);
  });

  it("composing a wave frame costs under 2 ms", () => {
    const ctx: RenderCtx = {
      width: 100,
      rows: 30,
      theme: getTheme("rylow-dark"),
      caps: {
        colorDepth: 24,
        unicode: "full",
        kittyKeyboard: false,
        synchronizedOutput: false,
        bracketedPaste: false,
        hyperlinks: false,
      },
    };
    const wave = createWave(0);
    const frames = 300;
    let spent = 0n;
    for (let i = 1; i <= frames; i++) {
      waveFeed(wave, speech(i * 33), i * 33);
      const t0 = process.hrtime.bigint();
      renderVoiceWave(wave, ctx);
      spent += process.hrtime.bigint() - t0;
    }
    const ms = Number(spent) / 1e6 / frames;
    if (process.env.MOTION_REPORT) console.log(`wave compute: ${ms.toFixed(4)} ms/frame`);
    expect(ms).toBeLessThan(2);
  });

  it("over SSH (reduced): a still arch, 10 Hz at most, within 1.5 KB/s, no timers after stop", async () => {
    const { a, session, probe, motion, fv } = await listen({ SSH_CONNECTION: "1 2 3 4" });
    expect(motion.getProfile().mode).toBe("reduced");
    expect(a.getState().voice?.wave?.mode).toBe("reduced");
    expect(motion.clock.has("voice")).toBe(true);
    await advance(300, 50);
    probe.writes = 0;
    probe.bytes = 0;
    const frames0 = motion.frames;
    await advance(5000, 50, (t) => session.emit("level", speech(t)));
    const bytesPerSec = probe.bytes / 5;
    const framesPerSec = (motion.frames - frames0) / 5;
    if (process.env.MOTION_REPORT) {
      console.log(`wave ssh 5s: ${Math.round(bytesPerSec)} B/s, ${framesPerSec} frames/s`);
    }
    expect(framesPerSec).toBeLessThanOrEqual(10);
    expect(bytesPerSec).toBeLessThanOrEqual(1536);

    const s = fv.sessions[0];
    if (!s) throw new Error("no session");
    s.finalText = "ok";
    send(a, "\x00");
    await advance(500, 50);
    expect(a.getState().voice?.wave).toBeUndefined();
    expect(motion.clock.has("voice")).toBe(false);
    expect(motion.clock.armed).toBe(false);
  });

  it("focus out: still listening, the animation pauses (a static frame); focus in resumes", async () => {
    const { a, session, probe, motion } = await listen({});
    await advance(600, 33, () => session.emit("level", 0.5));
    a.handleInput({ type: "focus", focused: false } as never);
    await advance(200, 33);
    probe.bytes = 0;
    const frames0 = motion.frames;
    await advance(1000, 33, () => session.emit("level", 0.9));
    expect(a.getState().voice?.phase).toBe("listening");
    expect(motion.frames).toBe(frames0);
    expect(probe.bytes).toBe(0);
    a.handleInput({ type: "focus", focused: true } as never);
    await advance(600, 33, () => session.emit("level", 0.9));
    expect(motion.frames).toBeGreaterThan(frames0);
    expect(probe.bytes).toBeGreaterThan(0);
  });

  it("exiting Rylow while listening: the session is cancelled, nothing animates, no timers", async () => {
    const { a, session, motion } = await listen({});
    await advance(500, 33);
    a.exit(0);
    expect(session.cancelled).toBe(true);
    expect(motion.clock.size).toBe(0);
    expect(motion.clock.armed).toBe(false);
    const printed = a
      .getState()
      .committedLines.map((l) => l.map((x) => x.text).join(""))
      .join("");
    expect(printed).not.toMatch(/[⠀-⣿]/);
  });

  it("motion off: no wave, no ticker, the text-only Listening row", async () => {
    const { a, motion } = await listen({ RYLOW_MOTION: "off" });
    expect(a.getState().voice?.phase).toBe("listening");
    expect(a.getState().voice?.wave).toBeUndefined();
    expect(motion.clock.has("voice")).toBe(false);
    expect(motion.clock.armed).toBe(false);
  });
});

function send(a: InteractiveApp, bytes: string): void {
  for (const ev of decodeInput(bytes)) a.handleInput(ev);
}
