// Real-model check through the controller (the UI wiring), gated like the voice package's own:
// runs only when RYLOW_VOICE_BENCH_DIR points at the benchmark folder (downloads/ and audio/).
// A recorded clip stands in for the microphone; models are linked, never copied.
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readWavFile, toMono16k } from "../../voice/src/capture/wav.js";
import { MODELS } from "../../voice/src/manifest.js";
import { benchDir, linkBenchModels } from "../../voice/test/helpers/bench-models.js";
import { keyEv, makeRig } from "./helpers/voice-fakes.js";

const enabled = !!benchDir();
let root = "";
let audio = "";
const saved = process.env.RYLOW_VOICE_MODELS_DIR;

beforeAll(async () => {
  if (!enabled) return;
  const linked = await linkBenchModels((id) => MODELS.find((m) => m.id === id)?.sha256 ?? "");
  if (!linked) throw new Error("bench models missing");
  root = linked.root;
  audio = linked.audio;
  process.env.RYLOW_VOICE_MODELS_DIR = root;
}, 60_000);
afterAll(async () => {
  if (saved === undefined) delete process.env.RYLOW_VOICE_MODELS_DIR;
  else process.env.RYLOW_VOICE_MODELS_DIR = saved;
  if (enabled) (await import("@rylow/voice")).shutdownVoice();
});

describe.skipIf(!enabled)("voice controller with the real local engine", () => {
  it("Ctrl+Space, a recorded clip, Ctrl+Space: gray partials, then the final text in the prompt, nothing sent", async () => {
    const real = await import("@rylow/voice");
    const samples = toMono16k(readWavFile(path.join(audio, "c06.wav")));
    let fed!: () => void;
    const allFed = new Promise<void>((r) => {
      fed = r;
    });
    const rig = makeRig();
    rig.host.loadVoice = async () => ({
      ok: true,
      voice: {
        ...real,
        createVoiceSession: (o: Parameters<typeof real.createVoiceSession>[0]) =>
          real.createVoiceSession({
            ...o,
            tailMs: 0,
            recorderFactory: async (h) => {
              const rec = new real.FileRecorder({ samples, speed: 20 });
              await rec.start({ ...h, onEnd: fed });
              return rec;
            },
          }),
      } as never,
    });
    // Real timers: the engine runs in its child process.
    const partials: string[] = [];
    const t0 = Date.now();
    rig.controller.applySettings();
    await rig.controller.warm();
    rig.press(keyEv(" ", { ctrl: true }));
    const sampler = setInterval(() => {
      if (rig.composer.ghost) partials.push(rig.composer.ghost);
    }, 25);
    await allFed;
    await rig.controller.stop();
    clearInterval(sampler);
    await new Promise((r) => setTimeout(r, 300));
    expect(rig.controller.ui.error).toBeUndefined();
    expect(rig.controller.ui.phase).toBe("idle");
    expect(partials.length).toBeGreaterThan(0);
    expect(rig.composer.ghost).toBeUndefined();
    expect(rig.composer.buffer.length).toBeGreaterThan(10);
    expect(rig.composer.cursor).toBe(rig.composer.buffer.length);
    console.info(`controller dictation took ${Date.now() - t0} ms; text: ${rig.composer.buffer}`);
  }, 90_000);
});
