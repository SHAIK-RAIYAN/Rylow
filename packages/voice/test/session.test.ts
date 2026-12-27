import { describe, expect, it } from "vitest";
import type { Recorder, RecorderHandlers } from "../src/capture/types.js";
import type { EngineHandlers, EngineResult, SttEngine } from "../src/engine/types.js";
import { createVoiceSession } from "../src/session.js";
import { type FinalMeta, VoiceError, type VoiceErrorInfo, type VoiceState } from "../src/types.js";
import { vocabularyFromTerms } from "../src/vocab/build.js";
import { startWsServer, type TestServer } from "./helpers/ws-server.js";

const FRAME = 1600;
const tone = () => Int16Array.from({ length: FRAME }, (_, i) => Math.round(Math.sin(i / 7) * 6000));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A recorder the test drives by hand. */
function fakeRecorder() {
  let h!: RecorderHandlers;
  let stopped = 0;
  const rec: Recorder = {
    kind: "file",
    start: async (handlers) => {
      h = handlers;
    },
    stop: async () => {
      stopped++;
    },
  };
  return {
    rec,
    frame: (pcm: Int16Array = tone()) => h.onFrame(pcm),
    error: (e: VoiceError) => h.onError(e),
    get stopped() {
      return stopped;
    },
  };
}

class FakeEngine implements SttEngine {
  readonly id = "local" as const;
  pushed: Int16Array[] = [];
  started = false;
  cancelled = false;
  constructor(
    private readonly h: EngineHandlers,
    private readonly result: EngineResult | VoiceError,
    private readonly startDelay = 0,
  ) {}
  async start() {
    if (this.startDelay) await sleep(this.startDelay);
    this.started = true;
  }
  push(pcm: Int16Array) {
    this.pushed.push(pcm);
    if (this.pushed.length === 1) this.h.onPartial("hello wor");
    if (this.pushed.length === 3) this.h.onPartial("hello world");
  }
  async finish(): Promise<EngineResult> {
    if (this.result instanceof VoiceError) throw this.result;
    return this.result;
  }
  cancel() {
    this.cancelled = true;
  }
}

function setup(
  result: EngineResult | VoiceError,
  over: Partial<Parameters<typeof createVoiceSession>[0]> = {},
  startDelay = 0,
) {
  const r = fakeRecorder();
  let engine!: FakeEngine;
  const session = createVoiceSession({
    recorderFactory: async (h) => {
      await r.rec.start(h);
      return r.rec;
    },
    engineFactory: (h) => {
      engine = new FakeEngine(h, result, startDelay);
      return engine;
    },
    tailMs: 0,
    env: {},
    ...over,
  });
  const log: string[] = [];
  const events = {
    states: [] as VoiceState[],
    partials: [] as string[],
    levels: [] as number[],
    finals: [] as Array<{ text: string; meta: FinalMeta }>,
    errors: [] as VoiceErrorInfo[],
  };
  session.on("state", (s) => {
    events.states.push(s);
    log.push(`state:${s}`);
  });
  session.on("partial", (t) => {
    events.partials.push(t);
    log.push("partial");
  });
  session.on("level", (l) => events.levels.push(l));
  session.on("final", (text, meta) => {
    events.finals.push({ text, meta });
    log.push("final");
  });
  session.on("error", (e) => {
    events.errors.push(e);
    log.push(`error:${e.code}`);
  });
  return { r, session, events, log, engine: () => engine };
}

describe("VoiceSession event order", () => {
  it("emits starting, listening, partials and levels, then finalizing, final, idle", async () => {
    const { r, session, events, log, engine } = setup({ text: "hello world", speech: true });
    await session.start();
    for (let i = 0; i < 4; i++) r.frame();
    await sleep(5);
    const text = await session.stop();
    expect(text).toBe("hello world");
    expect(log).toEqual([
      "state:starting",
      "state:listening",
      "partial",
      "partial",
      "state:finalizing",
      "state:idle",
      "final",
    ]);
    expect(events.states).toEqual(["starting", "listening", "finalizing", "idle"]);
    expect(events.partials).toEqual(["hello wor", "hello world"]);
    expect(events.finals[0]?.text).toBe("hello world");
    // the final is emitted once the session is idle again, so a handler may start a new one
    expect(events.levels.length).toBe(8); // two meter values per 100 ms frame: 20 Hz
    expect(events.levels.every((l) => l >= 0 && l <= 1)).toBe(true);
    expect(Math.max(...events.levels)).toBeGreaterThan(0.3);
    expect(engine().pushed.length).toBe(4);
    expect(r.stopped).toBe(1);
  });

  it("buffers audio while the engine is still loading and replays it in order", async () => {
    const { r, session, engine } = setup({ text: "ok", speech: true }, {}, 60);
    await session.start();
    const a = tone();
    a[0] = 111;
    r.frame(a);
    const b = tone();
    b[0] = 222;
    r.frame(b);
    expect(engine().pushed.length).toBe(0);
    await sleep(120);
    r.frame();
    expect(engine().pushed.map((p) => p[0])).toEqual([111, 222, 0]);
    await session.stop();
  });

  it("returns an empty final (not an error) when no speech was found", async () => {
    const { r, session, events } = setup({ text: "", speech: false });
    await session.start();
    r.frame();
    expect(await session.stop()).toBe("");
    expect(events.errors).toEqual([]);
    expect(events.finals[0]?.text).toBe("");
    expect(session.state).toBe("idle");
  });

  it("cancel() drops everything and emits no final", async () => {
    const { r, session, events, engine } = setup({ text: "x", speech: true });
    await session.start();
    r.frame();
    session.cancel();
    await sleep(5);
    expect(events.finals).toEqual([]);
    expect(session.state).toBe("idle");
    expect(engine().cancelled).toBe(true);
    expect(r.stopped).toBe(1);
  });

  it("can start again after a final", async () => {
    const { r, session, events } = setup({ text: "again", speech: true });
    await session.start();
    r.frame();
    await session.stop();
    await session.start();
    r.frame();
    expect(await session.stop()).toBe("again");
    expect(events.finals.length).toBe(2);
  });
});

describe("VoiceSession post-processing", () => {
  it("corrects the final with the vocabulary and keeps raw and corrections", async () => {
    const vocabulary = vocabularyFromTerms(
      ["Kubernetes|cuber nettys", "src/config.ts"],
      ["src/config.ts"],
    );
    const { r, session, events } = setup(
      { text: "um deploy on cuber nettys using src slash config dot ts", speech: true },
      { vocabulary },
    );
    await session.start();
    r.frame();
    const text = await session.stop();
    expect(text).toBe("deploy on Kubernetes using src/config.ts");
    const meta = events.finals[0]?.meta;
    expect(meta?.raw).toBe("um deploy on cuber nettys using src slash config dot ts");
    expect(meta?.corrections.map((c) => c.kind).sort()).toEqual(["filler", "spoken-form", "term"]);
    expect(meta?.engine).toBe("local");
    expect(meta?.fellBackToLocal).toBe(false);
    expect(meta?.audioSec).toBeCloseTo(0.1, 1);
  });

  it("postProcess:false returns the engine text untouched", async () => {
    const { r, session } = setup({ text: "um hello", speech: true }, { postProcess: false });
    await session.start();
    r.frame();
    expect(await session.stop()).toBe("um hello");
  });
});

describe("VoiceSession limits and device errors", () => {
  it("stops at the maximum length with TOO_LONG and keeps what was captured", async () => {
    const { r, session, events } = setup(
      { text: "long speech", speech: true },
      { maxDurationMs: 300 },
    );
    await session.start();
    for (let i = 0; i < 5; i++) r.frame();
    await sleep(30);
    expect(events.errors[0]).toMatchObject({ code: "TOO_LONG", fatal: false });
    expect(events.finals[0]?.text).toBe("long speech");
    expect(events.finals[0]?.meta.truncated).toBe(true);
    expect(session.state).toBe("idle");
    expect(await session.stop()).toBe("long speech"); // handed over once
    expect(await session.stop()).toBe("");
  });

  it("a microphone that returns only zeros is reported as MIC_PERMISSION", async () => {
    const { r, session, events } = setup({ text: "x", speech: true });
    await session.start();
    for (let i = 0; i < 16; i++) r.frame(new Int16Array(FRAME));
    await sleep(5);
    expect(events.errors[0]).toMatchObject({ code: "MIC_PERMISSION", fatal: true });
    expect(events.errors[0]?.hint.length).toBeGreaterThan(10);
    expect(session.state).toBe("error");
    expect(r.stopped).toBe(1);
  });

  it("losing the device mid-recording keeps the audio and still finalizes", async () => {
    const { r, session, events } = setup({ text: "half a sentence", speech: true });
    await session.start();
    r.frame();
    r.frame();
    r.error(new VoiceError("DEVICE_CHANGED", "lost", "hint"));
    await sleep(30);
    expect(events.errors[0]).toMatchObject({ code: "DEVICE_CHANGED", fatal: false });
    expect(events.finals[0]?.text).toBe("half a sentence");
    expect(session.state).toBe("idle");
  });

  it("a recorder that cannot open is a fatal error and start() rejects", async () => {
    const events: VoiceErrorInfo[] = [];
    const session = createVoiceSession({
      recorderFactory: async () => {
        throw new VoiceError("NO_MIC", "No microphone found", "plug one in");
      },
      engineFactory: (h) => new FakeEngine(h, { text: "", speech: false }),
      env: {},
    });
    session.on("error", (e) => events.push(e));
    await expect(session.start()).rejects.toMatchObject({ code: "NO_MIC" });
    expect(events[0]).toMatchObject({ code: "NO_MIC", fatal: true, hint: "plug one in" });
    expect(session.state).toBe("error");
  });

  it("refuses to start over SSH", async () => {
    const session = createVoiceSession({ env: { SSH_CONNECTION: "a b c d" } });
    const errors: VoiceErrorInfo[] = [];
    session.on("error", (e) => errors.push(e));
    await expect(session.start()).rejects.toMatchObject({ code: "SSH_NO_MIC" });
    expect(errors[0]?.code).toBe("SSH_NO_MIC");
  });

  it("an engine that fails to start is a fatal error with its code", async () => {
    const { session, events, r } = setup({ text: "", speech: false });
    const failing = createVoiceSession({
      recorderFactory: async (h) => {
        await r.rec.start(h);
        return r.rec;
      },
      engineFactory: () => ({
        id: "local",
        start: async () => {
          throw new VoiceError("MODEL_MISSING", "models missing", "download them");
        },
        push: () => {},
        finish: async () => ({ text: "", speech: false }),
        cancel: () => {},
      }),
      env: {},
    });
    const errs: VoiceErrorInfo[] = [];
    failing.on("error", (e) => errs.push(e));
    await failing.start();
    await sleep(20);
    expect(errs[0]).toMatchObject({ code: "MODEL_MISSING", fatal: true });
    void session;
    void events;
  });
});

describe("cloud engines", () => {
  it("fails with AUTH when no key is configured", async () => {
    const session = createVoiceSession({
      engine: "deepgram",
      credentials: () => undefined,
      env: {},
    });
    const errors: VoiceErrorInfo[] = [];
    session.on("error", (e) => errors.push(e));
    await expect(session.start()).rejects.toMatchObject({ code: "AUTH" });
    expect(errors[0]?.hint).toMatch(/Keys/);
  });

  it("NOT_IMPLEMENTED for ElevenLabs and Soniox", async () => {
    for (const engine of ["elevenlabs", "soniox"] as const) {
      const session = createVoiceSession({ engine, credentials: () => "k", env: {} });
      await expect(session.start()).rejects.toMatchObject({ code: "NOT_IMPLEMENTED" });
    }
  });

  it("falls back to the local decoder when the cloud engine breaks mid-session", async () => {
    const decoded: number[] = [];
    const { r, session, events } = setup(new VoiceError("NETWORK", "lost"), {
      engine: "deepgram",
      fallbackDecoder: async (pcm) => {
        decoded.push(pcm.length);
        return { text: "local text", speech: true };
      },
    });
    await session.start();
    r.frame();
    r.frame();
    const text = await session.stop();
    expect(text).toBe("local text");
    expect(decoded).toEqual([FRAME * 2]);
    expect(events.finals[0]?.meta).toMatchObject({ fellBackToLocal: true, engine: "local" });
  });

  describe("with a real Deepgram client against a local server", () => {
    let srv: TestServer;

    async function run(reject: number | undefined, headers: Record<string, string> = {}) {
      srv = await startWsServer();
      if (reject) {
        srv.rejectUpgrade = () => reject;
        srv.onHttp = (_q, res) => {
          res.writeHead(reject, headers).end();
        };
      } else {
        srv.onConnection = (c) =>
          c.sendText(
            JSON.stringify({
              type: "Results",
              is_final: false,
              channel: { alternatives: [{ transcript: "cloud hi" }] },
            }),
          );
      }
      const r = fakeRecorder();
      const local = { started: 0 };
      const session = createVoiceSession({
        engine: "deepgram",
        credentials: () => "secret-key-xyz",
        cloudEndpoint: srv.base,
        recorderFactory: async (h) => {
          await r.rec.start(h);
          return r.rec;
        },
        localEngineFactory: (h) =>
          ({
            id: "local",
            start: async () => {
              local.started++;
            },
            push: () => h.onPartial("local partial"),
            finish: async () => ({ text: "local final", speech: true }),
            cancel: () => {},
          }) satisfies SttEngine,
        fallbackDecoder: async () => ({ text: "local final", speech: true }),
        tailMs: 0,
        env: {},
      });
      const errors: VoiceErrorInfo[] = [];
      const partials: string[] = [];
      session.on("error", (e) => errors.push(e));
      session.on("partial", (p) => partials.push(p));
      return { r, session, errors, partials, local };
    }

    it("a rejected key falls back to local with a non-fatal AUTH notice", async () => {
      const x = await run(401);
      await x.session.start();
      x.r.frame();
      await sleep(300);
      x.r.frame();
      const text = await x.session.stop();
      expect(text).toBe("local final");
      expect(x.errors[0]).toMatchObject({ code: "AUTH", fatal: false });
      expect(JSON.stringify(x.errors)).not.toContain("secret-key-xyz");
      expect(x.local.started).toBe(1);
      await srv.close();
    });

    it("rate limiting reports the wait time and falls back", async () => {
      const x = await run(429, { "retry-after": "12" });
      await x.session.start();
      x.r.frame();
      await sleep(300);
      await x.session.stop();
      expect(x.errors[0]).toMatchObject({ code: "RATE_LIMIT", fatal: false, retryAfterSec: 12 });
      await srv.close();
    });

    it("a healthy connection streams cloud partials", async () => {
      const x = await run(undefined);
      await x.session.start();
      x.r.frame();
      await sleep(200);
      x.r.frame();
      expect(x.partials).toContain("cloud hi");
      expect(x.local.started).toBe(0);
      x.session.cancel();
      await srv.close();
    });
  });
});
