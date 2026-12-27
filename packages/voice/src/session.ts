import { isSshSession, type Os, osOf, permissionDenied, sshNoMic } from "./capture/errors.js";
import { startRecorder } from "./capture/probe.js";
import type { Recorder, RecorderHandlers, RecorderKind } from "./capture/types.js";
import { installedModels } from "./download.js";
import { createCloudEngine } from "./engine/cloud/index.js";
import { LocalEngine, sherpaResolvable } from "./engine/local.js";
import type { EngineHandlers, EngineResult, SttEngine } from "./engine/types.js";
import {
  type CorrectionRecord,
  type FinalMeta,
  type Vocabulary,
  type VoiceCredentialProvider,
  type VoiceEngineId,
  VoiceError,
  type VoiceEvents,
  type VoiceLanguage,
  type VoiceProfile,
  type VoiceSession,
  type VoiceState,
} from "./types.js";
import { postCorrect } from "./vocab/correct.js";

export interface VoiceSessionOptions {
  /** Default "local". Cloud engines need `credentials` and are used only when selected. */
  engine?: VoiceEngineId;
  /** Local model set. Default "standard". */
  profile?: VoiceProfile;
  /** Default "en". Cloud engines use it (en-IN, en-GB, en-US); local is English-only. */
  language?: VoiceLanguage;
  /** Dictation vocabulary (see buildVocabulary). Drives hotwords, keyterms and post-correction. */
  vocabulary?: Vocabulary;
  /** Model cache root. Default: the OS cache dir. */
  modelsDir?: string;
  /** Supplies cloud API keys. Never logged. */
  credentials?: VoiceCredentialProvider;
  /** Recording cap. Default 120000 ms: then TOO_LONG, and what was captured is kept. */
  maxDurationMs?: number;
  /** Device id from listInputDevices(). Default: the system default input. */
  deviceId?: string;
  /** Prefer a capture back end. Default: the ladder pvrecorder, ffmpeg, sox, arecord. */
  recorder?: RecorderKind;
  /** After stop(), wait up to this long for one more frame so the last syllable is kept. Default 100. */
  tailMs?: number;
  /** Spoken-form, vocabulary and filler post-processing of finals. Default true. */
  postProcess?: boolean;
  /** Also correct live partials (cheap). Default true. */
  correctPartials?: boolean;
  /** sherpa hotwords from the vocabulary. Default true. */
  hotwords?: boolean;
  env?: NodeJS.ProcessEnv;
  /** Test seams. */
  recorderFactory?: (handlers: RecorderHandlers) => Promise<Recorder>;
  engineFactory?: (handlers: EngineHandlers) => SttEngine;
  fallbackDecoder?: (pcm: Int16Array) => Promise<EngineResult>;
  localEngineFactory?: (handlers: EngineHandlers) => SttEngine;
  cloudEndpoint?: string;
}

const ZERO_FRAMES_LIMIT = 15; // 1.5 s of digital silence means the device gives no data

function levelOf(pcm: Int16Array, from: number, to: number): number {
  let sum = 0;
  for (let i = from; i < to; i++) {
    const v = (pcm[i] as number) / 32768;
    sum += v * v;
  }
  const rms = Math.sqrt(sum / Math.max(1, to - from));
  if (rms <= 0) return 0;
  const db = 20 * Math.log10(rms);
  return Math.max(0, Math.min(1, (db + 55) / 55));
}

type Listeners = { [K in keyof VoiceEvents]: Set<VoiceEvents[K]> };

class Session implements VoiceSession {
  state: VoiceState = "idle";
  private readonly listeners: Listeners = {
    partial: new Set(),
    final: new Set(),
    level: new Set(),
    state: new Set(),
    error: new Set(),
  };

  private recorder: Recorder | undefined;
  private engine: SttEngine | undefined;
  private engineId: VoiceEngineId = "local";
  private engineReady: Promise<void> | undefined;
  private engineOk = false;
  private frames: Int16Array[] = [];
  private pushed = 0;
  private samples = 0;
  private zeroRun = 0;
  private sawSignal = false;
  private truncated = false;
  private cloudFailed: VoiceError | undefined;
  private lastPartial = "";
  private startedAt = 0;
  private firstPartialAt: number | null = null;
  private finalizing: Promise<string> | undefined;
  private epoch = 0;
  /** Frames are taken while listening and for one tail frame after stop(). */
  private accepting = false;
  private autoText: string | undefined;

  constructor(private readonly o: VoiceSessionOptions) {}

  on<K extends keyof VoiceEvents>(event: K, listener: VoiceEvents[K]): () => void {
    (this.listeners[event] as Set<VoiceEvents[K]>).add(listener);
    return () => this.off(event, listener);
  }
  off<K extends keyof VoiceEvents>(event: K, listener: VoiceEvents[K]): void {
    (this.listeners[event] as Set<VoiceEvents[K]>).delete(listener);
  }
  private emit<K extends keyof VoiceEvents>(event: K, ...args: Parameters<VoiceEvents[K]>): void {
    for (const fn of [...(this.listeners[event] as Set<(...a: unknown[]) => void>)]) {
      try {
        fn(...args);
      } catch {
        /* a listener must never break capture */
      }
    }
  }
  private setState(s: VoiceState): void {
    if (this.state === s) return;
    this.state = s;
    this.emit("state", s);
  }
  private fail(err: VoiceError, fatal: boolean): void {
    if (fatal && this.state === "error") return;
    this.emit("error", err.toInfo(fatal));
    if (fatal) this.setState("error");
  }

  /* ------------------------------------------------------------------ start */

  async start(): Promise<void> {
    if (this.state === "starting" || this.state === "listening" || this.state === "finalizing") {
      return;
    }
    this.reset();
    const epoch = ++this.epoch;
    this.setState("starting");
    try {
      if (isSshSession(this.o.env ?? process.env) && !this.o.recorderFactory) throw sshNoMic();
      await this.createEngine(epoch);
      // Capture starts at once; the engine may still be loading. Audio is buffered.
      const handlers: RecorderHandlers = {
        onFrame: (pcm) => this.onFrame(pcm, epoch),
        onError: (e) => this.onRecorderError(e, epoch),
      };
      this.recorder = this.o.recorderFactory
        ? await this.o.recorderFactory(handlers)
        : await startRecorder(handlers, {
            ...(this.o.recorder ? { prefer: this.o.recorder } : {}),
            ...(this.o.deviceId ? { deviceId: this.o.deviceId } : {}),
            ...(this.o.env ? { env: this.o.env } : {}),
          });
      if (epoch !== this.epoch || (this.state as VoiceState) !== "starting") {
        await this.recorder.stop().catch(() => {});
        return;
      }
      this.startedAt = performance.now();
      this.setState("listening");
    } catch (e) {
      if (epoch !== this.epoch) return;
      await this.teardown();
      const err =
        e instanceof VoiceError ? e : new VoiceError("ENGINE_FAILED", (e as Error).message);
      this.fail(err, true);
      throw err;
    }
  }

  private reset(): void {
    this.frames = [];
    this.pushed = 0;
    this.samples = 0;
    this.zeroRun = 0;
    this.sawSignal = false;
    this.truncated = false;
    this.cloudFailed = undefined;
    this.lastPartial = "";
    this.firstPartialAt = null;
    this.finalizing = undefined;
    this.engine = undefined;
    this.engineReady = undefined;
    this.engineOk = false;
    this.accepting = true;
    this.autoText = undefined;
  }

  private handlers(): EngineHandlers {
    return {
      onPartial: (text) => this.onPartial(text),
      onError: (err, fatal) => {
        if (this.state === "idle") return;
        if (!fatal && this.engineId !== "local") {
          this.cloudFailed = err;
          this.fail(err, false);
          return;
        }
        this.fail(err, fatal);
        if (fatal) void this.teardown();
      },
    };
  }

  private async resolveKey(id: Exclude<VoiceEngineId, "local">): Promise<string> {
    const key = await this.o.credentials?.(id);
    if (!key) {
      throw new VoiceError(
        "AUTH",
        `No ${id} API key is set`,
        "Add the key in /settings > Keys (voice), or choose the local engine.",
      );
    }
    return key;
  }

  private localAvailable(): boolean {
    if (this.o.engineFactory || this.o.fallbackDecoder || this.o.localEngineFactory) return true;
    const profile = this.o.profile ?? "standard";
    return (
      sherpaResolvable() &&
      installedModels(profile, this.o.modelsDir ? { dir: this.o.modelsDir } : {}).every(
        (m) => m.installed,
      )
    );
  }

  private newLocal(): SttEngine & { decodeClip(pcm: Int16Array): Promise<EngineResult> } {
    if (this.o.localEngineFactory) {
      const e = this.o.localEngineFactory(this.handlers());
      return Object.assign(e, {
        decodeClip: (pcm: Int16Array) =>
          this.o.fallbackDecoder
            ? this.o.fallbackDecoder(pcm)
            : Promise.reject(new VoiceError("ENGINE_FAILED", "no decoder")),
      });
    }
    return new LocalEngine({
      profile: this.o.profile ?? "standard",
      ...(this.o.modelsDir ? { modelsDir: this.o.modelsDir } : {}),
      ...(this.o.vocabulary ? { vocabulary: this.o.vocabulary } : {}),
      ...(this.o.hotwords !== undefined ? { hotwords: this.o.hotwords } : {}),
      handlers: this.handlers(),
    });
  }

  private async createEngine(epoch: number): Promise<void> {
    const want = this.o.engine ?? "local";
    this.engineId = want;
    if (this.o.engineFactory) {
      this.engine = this.o.engineFactory(this.handlers());
    } else if (want === "local") {
      this.engine = this.newLocal();
    } else {
      const apiKey = await this.resolveKey(want);
      this.engine = createCloudEngine(want, {
        apiKey,
        language: this.o.language ?? "en",
        handlers: this.handlers(),
        ...(this.o.vocabulary ? { vocabulary: this.o.vocabulary } : {}),
        ...(this.o.cloudEndpoint ? { endpoint: this.o.cloudEndpoint } : {}),
      });
    }
    const engine = this.engine;
    this.engineReady = engine
      .start()
      .then(() => {
        this.engineOk = true;
        this.flushToEngine();
      })
      .catch(async (e: unknown) => {
        const err =
          e instanceof VoiceError ? e : new VoiceError("ENGINE_FAILED", (e as Error).message);
        if (this.engineId !== "local" && this.localAvailable() && !this.o.engineFactory) {
          // Cloud could not start (key rejected, rate limit, credits, offline): dictate locally.
          this.fail(err, false);
          this.cloudFailed = err;
          this.engineId = "local";
          const local = this.newLocal();
          this.engine = local;
          await local.start();
          if (epoch !== this.epoch) {
            // Cancelled while the fallback was loading: it was created after teardown, so stop it here.
            local.cancel();
            return;
          }
          this.engineOk = true;
          this.flushToEngine();
          return;
        }
        throw err;
      });
    // A start failure surfaces at stop() or through the error event; never as an unhandled rejection.
    this.engineReady.catch((e: unknown) => {
      if (this.state === "idle") return;
      const err =
        e instanceof VoiceError ? e : new VoiceError("ENGINE_FAILED", (e as Error).message);
      this.fail(err, true);
      void this.teardown();
    });
  }

  private flushToEngine(): void {
    const engine = this.engine;
    if (!engine || !this.engineOk) return;
    while (this.pushed < this.frames.length) {
      engine.push(this.frames[this.pushed] as Int16Array);
      this.pushed++;
    }
  }

  /* ------------------------------------------------------------------ audio */

  private onFrame(pcm: Int16Array, epoch: number): void {
    if (epoch !== this.epoch || !this.accepting) return;
    this.frames.push(pcm);
    this.samples += pcm.length;
    // ~20 Hz mic meter: one value per 50 ms half-frame
    const half = pcm.length >> 1;
    this.emit("level", levelOf(pcm, 0, half));
    this.emit("level", levelOf(pcm, half, pcm.length));
    let nonZero = false;
    for (let i = 0; i < pcm.length; i += 8) {
      if (pcm[i] !== 0) {
        nonZero = true;
        break;
      }
    }
    if (nonZero) {
      this.sawSignal = true;
      this.zeroRun = 0;
    } else if (!this.sawSignal && ++this.zeroRun === ZERO_FRAMES_LIMIT) {
      const os: Os = osOf();
      this.fail(
        permissionDenied(
          os,
          undefined,
          "the microphone returned no audio at all; it is muted or blocked",
        ),
        true,
      );
      void this.teardown();
      return;
    }
    this.flushToEngine();
    const max = this.o.maxDurationMs ?? 120_000;
    if (this.samples / 16 >= max && !this.truncated) {
      this.truncated = true;
      this.fail(
        new VoiceError(
          "TOO_LONG",
          `Recording stopped after ${Math.round(max / 1000)} seconds`,
          "What you said so far is kept. Press the key again to continue.",
        ),
        false,
      );
      void this.finalize();
    }
  }

  private onRecorderError(err: VoiceError, epoch: number): void {
    if (epoch !== this.epoch || !this.accepting) return;
    if (err.code === "DEVICE_CHANGED" && this.samples > 0) {
      // keep what we have, finish normally
      this.fail(err, false);
      void this.finalize();
      return;
    }
    this.fail(err, true);
    void this.teardown();
  }

  private onPartial(text: string): void {
    if (!this.accepting && this.state !== "finalizing") return;
    if (this.firstPartialAt === null) this.firstPartialAt = performance.now();
    let shown = text;
    if (this.o.correctPartials !== false && this.o.vocabulary) {
      shown = postCorrect(text, this.o.vocabulary, { fillers: false }).text;
    }
    if (shown === this.lastPartial) return;
    this.lastPartial = shown;
    this.emit("partial", shown);
  }

  /* ------------------------------------------------------------------ stop */

  stop(): Promise<string> {
    if (this.state === "finalizing" && this.finalizing) return this.finalizing;
    if (this.state === "idle" && this.autoText !== undefined) {
      // The session ended by itself (TOO_LONG, lost device): hand over that text once.
      const t = this.autoText;
      this.autoText = undefined;
      return Promise.resolve(t);
    }
    if (this.state !== "listening" && this.state !== "starting") return Promise.resolve("");
    return this.finalize(false);
  }

  private finalize(auto = true): Promise<string> {
    if (this.finalizing) return this.finalizing;
    this.finalizing = this.doFinalize().then((t) => {
      if (auto) this.autoText = t;
      return t;
    });
    return this.finalizing;
  }

  private async doFinalize(): Promise<string> {
    const epoch = this.epoch;
    const t0 = performance.now();
    this.setState("finalizing");
    try {
      // Take one more frame (the audio just before the key came up), then close capture.
      await this.tailFrame();
      this.accepting = false;
      const recorder = this.recorder;
      this.recorder = undefined;
      const stopped = recorder?.stop().catch(() => {});
      const engine0 = this.engine;
      if (!engine0) throw new VoiceError("ENGINE_FAILED", "voice engine was not created");
      await this.engineReady;
      if (epoch !== this.epoch) return "";
      const engine = this.engine as SttEngine;
      this.flushToEngine();

      let result: EngineResult | undefined;
      let fellBack = this.engineId === "local" && this.cloudFailed !== undefined;
      try {
        result = await engine.finish();
      } catch (e) {
        if (this.engineId === "local") throw e;
        // The cloud engine broke mid-session: decode the captured audio locally.
        const err = e instanceof VoiceError ? e : new VoiceError("NETWORK", (e as Error).message);
        this.cloudFailed ??= err;
        result = undefined;
      }
      if (!result && this.cloudFailed) {
        if (this.localAvailable() || this.o.fallbackDecoder) {
          result = await this.decodeLocally();
          fellBack = true;
        } else {
          // Nothing local to fall back to: keep the last text the cloud sent.
          result = { text: this.lastPartial, speech: this.lastPartial.length > 0 };
          this.fail(this.cloudFailed, false);
        }
      }
      if (!result) throw new VoiceError("ENGINE_FAILED", "voice engine returned nothing");
      await stopped;
      if (epoch !== this.epoch) return "";

      const raw = result.speech ? result.text : "";
      let text = raw;
      let corrections: CorrectionRecord[] = [];
      if (raw && this.o.postProcess !== false) {
        const r = postCorrect(raw, this.o.vocabulary ?? { terms: [], files: [] });
        text = r.text;
        corrections = r.corrections;
      }
      const meta: FinalMeta = {
        raw,
        corrections,
        engine: fellBack ? "local" : this.engineId,
        fellBackToLocal: fellBack,
        finalLatencyMs: Math.round(performance.now() - t0),
        firstPartialMs:
          this.firstPartialAt === null ? null : Math.round(this.firstPartialAt - this.startedAt),
        audioSec: +(this.samples / 16000).toFixed(2),
        truncated: this.truncated,
      };
      this.setState("idle");
      this.emit("final", text, meta);
      return text;
    } catch (e) {
      const err =
        e instanceof VoiceError ? e : new VoiceError("ENGINE_FAILED", (e as Error).message);
      this.fail(err, true);
      await this.teardown();
      return "";
    }
  }

  private tailFrame(): Promise<void> {
    const ms = this.o.tailMs ?? 100;
    const before = this.frames.length;
    return new Promise<void>((resolve) => {
      if (ms <= 0 || before === 0) return resolve();
      const t0 = performance.now();
      const tick = () => {
        if (this.frames.length > before || performance.now() - t0 >= ms) return resolve();
        setTimeout(tick, 10);
      };
      tick();
    });
  }

  private async decodeLocally(): Promise<EngineResult> {
    const all = new Int16Array(this.samples);
    let o = 0;
    for (const f of this.frames) {
      all.set(f, o);
      o += f.length;
    }
    if (this.o.fallbackDecoder) return this.o.fallbackDecoder(all);
    return this.newLocal().decodeClip(all);
  }

  /* ------------------------------------------------------------------ cancel */

  cancel(): void {
    if (this.state === "idle") return;
    this.epoch++;
    this.accepting = false;
    void this.teardown();
    this.setState("idle");
  }

  private async teardown(): Promise<void> {
    this.accepting = false;
    const rec = this.recorder;
    const eng = this.engine;
    this.recorder = undefined;
    this.finalizing = undefined;
    try {
      eng?.cancel();
    } catch {
      /* ignore */
    }
    await rec?.stop().catch(() => {});
  }
}

/** Creates a dictation session. Nothing starts (no mic, no network, no models) until start(). */
export function createVoiceSession(opts: VoiceSessionOptions = {}): VoiceSession {
  return new Session(opts);
}
