import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { groupSegments, rms } from "../src/engine/audio-utils.js";
import { bpeModelToVocab } from "../src/engine/bpe.js";
import {
  encodeAudio,
  encodeFrame,
  encodeJson,
  FRAME_AUDIO,
  FRAME_JSON,
  FrameDecoder,
  MAX_FRAME,
  payloadToInt16,
} from "../src/engine/framing.js";
import {
  LocalEngine,
  mapWorkerError,
  resolveLocalModels,
  WorkerClient,
} from "../src/engine/local.js";
import { MODELS } from "../src/manifest.js";

afterAll(() => WorkerClient.shutdown());

describe("IPC framing", () => {
  it("round-trips JSON and audio frames split at arbitrary byte boundaries", () => {
    const pcm = Int16Array.from({ length: 1600 }, (_, i) => i - 800);
    const wire = Buffer.concat([
      encodeJson({ t: "begin", id: 1, streaming: true }),
      encodeAudio(pcm),
      encodeJson({ t: "end", id: 2, text: "héllo ✓" }),
    ]);
    const dec = new FrameDecoder();
    const frames: Array<{ type: number; payload: Buffer }> = [];
    for (let o = 0; o < wire.length; o += 7) frames.push(...dec.push(wire.subarray(o, o + 7)));
    expect(frames.map((f) => f.type)).toEqual([FRAME_JSON, FRAME_AUDIO, FRAME_JSON]);
    expect(JSON.parse(frames[0]?.payload.toString() ?? "")).toEqual({
      t: "begin",
      id: 1,
      streaming: true,
    });
    expect(payloadToInt16(frames[1]?.payload as Buffer)).toEqual(pcm);
    expect(JSON.parse(frames[2]?.payload.toString() ?? "").text).toBe("héllo ✓");
  });

  it("rejects oversized and unknown frames", () => {
    const big = Buffer.alloc(5);
    big.writeUInt32LE(MAX_FRAME + 1, 0);
    big[4] = FRAME_JSON;
    expect(() => new FrameDecoder().push(big)).toThrow(/too large/);
    expect(() => new FrameDecoder().push(encodeFrame(9, Buffer.alloc(1)))).toThrow(
      /bad frame type/,
    );
  });

  it("waits for a complete frame", () => {
    const dec = new FrameDecoder();
    const f = encodeJson({ a: 1 });
    expect(dec.push(f.subarray(0, 3))).toEqual([]);
    expect(dec.push(f.subarray(3, f.length - 1))).toEqual([]);
    expect(dec.push(f.subarray(f.length - 1)).length).toBe(1);
  });
});

describe("audio helpers", () => {
  it("groups VAD segments into decode windows with padding", () => {
    const s = (x: number) => Math.round(x * 16000);
    const g = groupSegments(
      [
        [s(1), s(3)],
        [s(4), s(6)],
        [s(40), s(42)],
      ],
      s(50),
    );
    expect(g).toEqual([
      [s(0.75), s(6.25)],
      [s(39.75), s(42.25)],
    ]);
    // splits when a window would exceed the cap
    expect(
      groupSegments(
        [
          [s(0), s(20)],
          [s(21), s(40)],
        ],
        s(41),
        28,
      ).length,
    ).toBe(2);
    // clamps to the clip
    expect(groupSegments([[0, s(1)]], s(1))[0]).toEqual([0, s(1)]);
  });
  it("computes rms", () => {
    expect(rms(new Int16Array(100))).toBe(0);
    expect(rms(new Int16Array(100).fill(16384))).toBeCloseTo(0.5, 3);
  });
});

describe("bpe.model to bpe.vocab", () => {
  function varint(n: number): number[] {
    const out: number[] = [];
    let v = n;
    while (v > 127) {
      out.push((v & 0x7f) | 0x80);
      v = Math.floor(v / 128);
    }
    out.push(v);
    return out;
  }
  function piece(p: string, score: number): Buffer {
    const text = Buffer.from(p);
    const f = Buffer.alloc(4);
    f.writeFloatLE(score);
    const inner = Buffer.concat([
      Buffer.from([0x0a, ...varint(text.length)]),
      text,
      Buffer.from([0x15]),
      f,
      Buffer.from([0x18, 1]),
    ]);
    return Buffer.concat([Buffer.from([0x0a, ...varint(inner.length)]), inner]);
  }
  it("derives piece and score lines from a SentencePiece model", () => {
    const trainer = Buffer.from([0x12, 0x03, 0x0a, 0x01, 0x78]); // field 2, skipped
    const model = Buffer.concat([
      piece("<unk>", 0),
      piece("▁THE", -3.5),
      piece("S", -4.25),
      trainer,
    ]);
    const vocab = bpeModelToVocab(model).trim().split("\n");
    expect(vocab).toEqual(["<unk>\t0.0", "▁THE\t-3.5", "S\t-4.25"]);
  });
  it("rejects garbage", () => {
    expect(() => bpeModelToVocab(Buffer.from([0xff, 0xff]))).toThrow();
    expect(() => bpeModelToVocab(Buffer.alloc(0))).toThrow(/no pieces/);
  });
});

describe("model resolution", () => {
  it("reports missing models and never claims the engine is ready", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-voice-res-"));
    const r = resolveLocalModels("standard", { dir, scratchDir: path.join(dir, ".work") });
    expect(r.missing.length).toBe(4);
    expect(r.init.stream).toBeUndefined();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("LocalEngine.prepare throws MODEL_MISSING with a hint, before spawning anything", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-voice-res-"));
    const e = new LocalEngine({ profile: "light", modelsDir: dir });
    await expect(e.prepare()).rejects.toMatchObject({ code: "MODEL_MISSING" });
    expect(WorkerClient.isRunning()).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("maps worker failures to voice errors", () => {
    expect(mapWorkerError("ENGINE_FAILED", "Cannot find module 'sherpa-onnx-node'").hint).toMatch(
      /npm install -g sherpa-onnx-node/,
    );
    expect(mapWorkerError("MODEL_MISSING", "x.onnx does not exist").code).toBe("MODEL_MISSING");
    expect(mapWorkerError("ENGINE_FAILED", "boom").code).toBe("ENGINE_FAILED");
  });

  it("the manifest has a checksum, size and license for every enabled model", () => {
    for (const m of MODELS) {
      expect(m.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(m.sizeBytes).toBeGreaterThan(1000);
      expect(m.license.length).toBeGreaterThan(2);
      expect(m.url).toMatch(/^https:\/\//);
    }
    expect(MODELS.find((m) => m.id === "kroko-en")?.enabled).toBe(false);
  });
});

describe("engine process", () => {
  it("starts from source, speaks the framed protocol over stdio and reports stats", async () => {
    const c = WorkerClient.get();
    const s = await c.stats();
    expect(s.rssMb).toBeGreaterThan(10);
    expect(s.pid).toBeGreaterThan(0);
    expect(WorkerClient.isRunning()).toBe(true);
  }, 20000);

  it("answers a bad init with an error instead of dying", async () => {
    const c = WorkerClient.get();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-voice-bad-"));
    const err = await c
      .request({
        t: "init",
        models: { vad: { model: path.join(dir, "nope.onnx") } },
        scratchDir: dir,
        threads: 1,
      })
      .catch((e) => e);
    expect(["MODEL_MISSING", "ENGINE_FAILED"]).toContain(err.code);
    // still alive afterwards
    expect((await c.stats()).rssMb).toBeGreaterThan(10);
    fs.rmSync(dir, { recursive: true, force: true });
  }, 30000);

  it("shutdown ends the process and the next use starts a fresh one", async () => {
    const first = WorkerClient.get().pid;
    WorkerClient.shutdown();
    await new Promise((r) => setTimeout(r, 300));
    expect(WorkerClient.isRunning()).toBe(false);
    const second = WorkerClient.get();
    await second.stats();
    expect(second.pid).not.toBe(first);
  }, 20000);
});
