// Real-model tests. They run only when RYLOW_VOICE_BENCH_DIR points at the benchmark's
// voice-bench folder (downloads/ and audio/). Models are linked from there, never copied.
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FileRecorder } from "../src/capture/file.js";
import { readWavFile, toMono16k } from "../src/capture/wav.js";
import { LocalEngine, WorkerClient } from "../src/engine/local.js";
import { MODELS } from "../src/manifest.js";
import { createVoiceSession } from "../src/session.js";
import { prepareVoice, voiceStatus } from "../src/status.js";
import type { FinalMeta, VoiceErrorInfo } from "../src/types.js";
import { vocabularyFromTerms } from "../src/vocab/build.js";
import { benchDir, linkBenchModels } from "./helpers/bench-models.js";

const enabled = !!benchDir();
let root = "";
let audio = "";

beforeAll(async () => {
  if (!enabled) return;
  const linked = await linkBenchModels((id) => MODELS.find((m) => m.id === id)?.sha256 ?? "");
  if (!linked) throw new Error("bench models missing");
  root = linked.root;
  audio = linked.audio;
}, 60_000);
afterAll(() => WorkerClient.shutdown());

const vocabulary = () =>
  vocabularyFromTerms(
    ["getUserById", "fetchUserRecord", "parseConfig", "useEffect", "timeout", "backoff"],
    ["src/config.ts"],
  );

async function dictate(file: string, over: Partial<Parameters<typeof createVoiceSession>[0]> = {}) {
  const samples = toMono16k(readWavFile(path.join(audio, file)));
  let fed!: () => void;
  const allFed = new Promise<void>((r) => {
    fed = r;
  });
  const session = createVoiceSession({
    modelsDir: root,
    recorderFactory: async (h) => {
      const rec = new FileRecorder({ samples, speed: 20 });
      await rec.start({ ...h, onEnd: fed });
      return rec;
    },
    tailMs: 0,
    env: {},
    ...over,
  });
  const partials: string[] = [];
  const states: string[] = [];
  const errors: VoiceErrorInfo[] = [];
  let meta: FinalMeta | undefined;
  session.on("partial", (p) => partials.push(p));
  session.on("state", (s) => states.push(s));
  session.on("error", (e) => errors.push(e));
  session.on("final", (_t, m) => {
    meta = m;
  });
  await session.start();
  await allFed; // every frame of the clip has been delivered
  const text = await session.stop();
  return { text, partials, states, errors, meta: meta as FinalMeta };
}

describe.skipIf(!enabled)("local hybrid engine with real models", () => {
  it("voiceStatus sees the models, the recorder ladder and the runtime", async () => {
    const st = await voiceStatus({ modelsDir: root });
    expect(st.runtime.sherpa).toBe(true);
    expect(st.models.allInstalled).toBe(true);
    expect(st.models.license.map((l) => l.license)).toContain("MIT");
    expect(st.engines.local.implemented).toBe(true);
    expect(st.engines.elevenlabs.implemented).toBe(false);
  }, 30_000);

  it("dictates a clip: live partials, then a Moonshine final with identifiers fixed", async () => {
    await prepareVoice({ modelsDir: root, vocabulary: vocabulary() });
    const r = await dictate("c06.wav", { vocabulary: vocabulary() });
    expect(r.errors).toEqual([]);
    expect(r.states).toEqual(["starting", "listening", "finalizing", "idle"]);
    expect(r.partials.length).toBeGreaterThan(2);
    expect(r.text.toLowerCase()).toContain("rename");
    expect(r.text).toContain("fetchUserRecord");
    expect(r.text).toMatch(/update every call site/i);
    expect(r.meta.raw).not.toBe(r.text);
    expect(r.meta.corrections.length).toBeGreaterThan(0);
    expect(r.meta.finalLatencyMs).toBeLessThan(2000);
  }, 60_000);

  it("transcribes plain dictation and paths accurately", async () => {
    const r = await dictate("c02.wav", { vocabulary: vocabulary() });
    expect(r.text).toContain("src/config.ts");
    expect(r.text).toContain("parseConfig");
    const t = await dictate("c10.wav", { vocabulary: vocabulary() });
    expect(t.text).toContain("useEffect");
    const u = await dictate("c09.wav", { vocabulary: vocabulary() });
    expect(u.text).toMatch(/timeout/);
    expect(u.text).toMatch(/backoff/);
  }, 90_000);

  it("silence and noise give an empty final and no error", async () => {
    let seed = 12345;
    const noise = Int16Array.from({ length: 16000 * 3 }, () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return (seed % 61) - 30;
    });
    let fed!: () => void;
    const allFed = new Promise<void>((r) => {
      fed = r;
    });
    const session = createVoiceSession({
      modelsDir: root,
      recorderFactory: async (h) => {
        const rec = new FileRecorder({ samples: noise, speed: 20 });
        await rec.start({ ...h, onEnd: fed });
        return rec;
      },
      tailMs: 0,
      env: {},
    });
    const errors: VoiceErrorInfo[] = [];
    session.on("error", (e) => errors.push(e));
    await session.start();
    await allFed;
    expect(await session.stop()).toBe("");
    expect(errors).toEqual([]);
  }, 30_000);

  it("keeps the warm process: a second session starts without reloading models", async () => {
    const t0 = performance.now();
    const r = await dictate("c01.wav");
    expect(r.text.toLowerCase()).toContain("auth middleware");
    expect(performance.now() - t0).toBeLessThan(4000);
  }, 30_000);

  it("decodeClip (the cloud fallback path) returns text for captured audio", async () => {
    const pcm = toMono16k(readWavFile(path.join(audio, "c03.wav")));
    const res = await new LocalEngine({ profile: "standard", modelsDir: root }).decodeClip(pcm);
    expect(res.speech).toBe(true);
    expect(res.text).toMatch(/npm run build/);
  }, 30_000);

  it("the quality profile decodes with Parakeet", async () => {
    const r = await dictate("c05.wav", { profile: "quality" });
    expect(r.errors).toEqual([]);
    expect(r.text).toMatch(/500 errors/);
  }, 120_000);
});
