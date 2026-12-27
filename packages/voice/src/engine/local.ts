import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isInstalled, modelDir } from "../download.js";
import { getModel, MODELS, type ModelEntry, PROFILES } from "../manifest.js";
import { resolveNative } from "../native.js";
import { modelsDir } from "../paths.js";
import { type Vocabulary, VoiceError, type VoiceProfile } from "../types.js";
import { sherpaHotwords } from "../vocab/limits.js";
import { engineWorkerFile, workerNodeArgs } from "../workers.js";
import { bpeModelToVocab } from "./bpe.js";
import { encodeAudio, encodeJson, FrameDecoder } from "./framing.js";
import type { FromWorker, ToWorker, WorkerInit } from "./protocol.js";
import type { EngineHandlers, EngineResult, SttEngine } from "./types.js";

const CHUNK_SAMPLES = 1600;

export interface LocalEngineOptions {
  profile: VoiceProfile;
  /** Model cache root. Default: the OS cache dir. */
  modelsDir?: string;
  /** Hotwords come from this vocabulary (sherpa modified beam search). */
  vocabulary?: Vocabulary;
  /** Use hotwords at all. Default true when a vocabulary is given. */
  hotwords?: boolean;
  /** ONNX threads. Default 1 (more threads spin at idle: 110-285 percent CPU in the benchmark). */
  threads?: number;
  /** Test seam: replace the manifest. */
  manifest?: readonly ModelEntry[];
  handlers?: EngineHandlers;
}

export interface ResolvedModels {
  init: WorkerInit["models"];
  missing: string[];
  hotwordLines: string[];
}

export function sherpaInstallHint(): string {
  return "Run /voice setup to install the speech runtime (sherpa-onnx-node, about 25 MB).";
}

/** Whether sherpa-onnx-node can be resolved from here. Does not load the native code. */
export function sherpaResolvable(): boolean {
  return resolveNative("sherpa-onnx-node") !== undefined;
}

function pick(dir: string, name: string): string {
  return path.join(dir, name);
}

/** Maps a profile and the installed model dirs to the worker's init message. */
export function resolveLocalModels(
  profile: VoiceProfile,
  opts: {
    dir?: string;
    manifest?: readonly ModelEntry[];
    scratchDir: string;
    vocabulary?: Vocabulary;
    hotwords?: boolean;
  },
): ResolvedModels {
  const root = opts.dir ?? modelsDir();
  const manifest = opts.manifest ?? MODELS;
  const spec = PROFILES[profile];
  const missing: string[] = [];
  const need = (id: string): string | undefined => {
    const entry = getModel(id, manifest);
    if (!isInstalled(root, entry)) {
      missing.push(entry.label);
      return undefined;
    }
    return modelDir(root, id);
  };
  const models: WorkerInit["models"] = {};
  const vad = need("silero-vad");
  if (vad) models.vad = { model: pick(vad, "silero_vad.onnx") };
  const stream = need("stream-zipformer-en");
  let hotwordLines: string[] = [];
  if (stream) {
    const s: NonNullable<WorkerInit["models"]["stream"]> = {
      dir: stream,
      encoder: pick(stream, "encoder-epoch-99-avg-1-chunk-16-left-128.int8.onnx"),
      decoder: pick(stream, "decoder-epoch-99-avg-1-chunk-16-left-128.int8.onnx"),
      joiner: pick(stream, "joiner-epoch-99-avg-1-chunk-16-left-128.int8.onnx"),
      tokens: pick(stream, "tokens.txt"),
    };
    if (opts.vocabulary && opts.hotwords !== false) {
      hotwordLines = sherpaHotwords(opts.vocabulary, 50, 1.5);
      if (hotwordLines.length) {
        const vocabFile = path.join(opts.scratchDir, "zipformer.bpe.vocab");
        try {
          if (!fs.existsSync(vocabFile)) {
            fs.mkdirSync(opts.scratchDir, { recursive: true });
            fs.writeFileSync(
              vocabFile,
              bpeModelToVocab(fs.readFileSync(pick(stream, "bpe.model"))),
            );
          }
          s.bpeVocab = vocabFile;
        } catch {
          hotwordLines = []; // hotwords are an extra: never fail the session over them
        }
      }
    }
    models.stream = s;
  }
  const punct = need("punct-en");
  if (punct)
    models.punct = { model: pick(punct, "model.int8.onnx"), bpeVocab: pick(punct, "bpe.vocab") };
  const finalDir = need(spec.finalModel);
  if (finalDir) {
    if (spec.finalModel.startsWith("parakeet")) {
      models.final = {
        kind: "parakeet",
        dir: finalDir,
        files: {
          encoder: pick(finalDir, "encoder.int8.onnx"),
          decoder: pick(finalDir, "decoder.int8.onnx"),
          joiner: pick(finalDir, "joiner.int8.onnx"),
          tokens: pick(finalDir, "tokens.txt"),
        },
      };
    } else {
      models.final = {
        kind: "moonshine",
        dir: finalDir,
        files: {
          encoder: pick(finalDir, "encoder_model.ort"),
          mergedDecoder: pick(finalDir, "decoder_model_merged.ort"),
          tokens: pick(finalDir, "tokens.txt"),
        },
      };
    }
  }
  return { init: models, missing, hotwordLines };
}

/* ------------------------------------------------------------------ worker client */

let crashTimes: number[] = [];

export class WorkerClient {
  private static current: WorkerClient | undefined;
  private child: ChildProcess;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (m: FromWorker) => void; reject: (e: Error) => void }
  >();
  private stderrTail = "";
  private dead = false;
  /** Latest init signature, so a repeat init for the same models costs nothing. */
  initKey = "";
  onPartial: ((text: string) => void) | undefined;
  onAsyncError: ((e: VoiceError) => void) | undefined;
  private idleTimer: NodeJS.Timeout | undefined;

  private constructor(file: string) {
    this.child = spawn(process.execPath, [...workerNodeArgs(file), file], {
      stdio: ["pipe", "ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const decoder = new FrameDecoder();
    this.child.stdio[3]?.on("data", (chunk: Buffer) => {
      try {
        for (const f of decoder.push(chunk)) {
          if (f.type === 1) this.onMessage(JSON.parse(f.payload.toString("utf8")) as FromWorker);
        }
      } catch (e) {
        // The stream is out of sync for good: reject what waits and stop the child.
        this.fail(
          new VoiceError("ENGINE_FAILED", `engine protocol error: ${(e as Error).message}`),
        );
        this.kill();
      }
    });
    this.child.stdio[3]?.on("error", () => {});
    this.child.stderr?.on("data", (d: Buffer) => {
      this.stderrTail = (this.stderrTail + String(d)).slice(-2000);
    });
    this.child.stdin?.on("error", () => {});
    this.child.on("error", (e) =>
      this.fail(new VoiceError("ENGINE_FAILED", `could not start the speech engine: ${e.message}`)),
    );
    this.child.on("exit", (code, signal) => {
      this.dead = true;
      if (WorkerClient.current === this) WorkerClient.current = undefined;
      const tail = this.stderrTail.trim().split("\n").slice(-3).join(" | ");
      const err = new VoiceError(
        "ENGINE_FAILED",
        `speech engine exited (${signal ?? code})${tail ? `: ${tail}` : ""}`,
        "Run the voice check from /settings; if it keeps failing, reinstall sherpa-onnx-node.",
      );
      if (this.pending.size > 0 || code !== 0) crashTimes.push(Date.now());
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
    });
    // An idle engine must never keep the app alive; a pending request must.
    this.setRef(false);
  }

  private setRef(on: boolean): void {
    const streams = [this.child.stdin, this.child.stdio[3], this.child.stderr] as Array<
      { ref?: () => void; unref?: () => void } | null | undefined
    >;
    if (on) {
      this.child.ref();
      for (const s of streams) s?.ref?.();
    } else {
      this.child.unref();
      for (const s of streams) s?.unref?.();
    }
  }

  /** The shared warm worker, started on first use. */
  static get(file: string = engineWorkerFile()): WorkerClient {
    const now = Date.now();
    crashTimes = crashTimes.filter((t) => now - t < 10_000);
    if (crashTimes.length >= 3) {
      throw new VoiceError(
        "ENGINE_FAILED",
        "Voice input is failing repeatedly and has been paused",
        "Check the speech runtime (sherpa-onnx-node) and try again in a few seconds.",
      );
    }
    if (!WorkerClient.current || WorkerClient.current.dead) {
      WorkerClient.current = new WorkerClient(file);
    }
    WorkerClient.current.touch();
    return WorkerClient.current;
  }

  static isRunning(): boolean {
    return !!WorkerClient.current && !WorkerClient.current.dead;
  }

  /** Stops the warm worker (app exit, or the person turned voice off). */
  static shutdown(): void {
    const c = WorkerClient.current;
    WorkerClient.current = undefined;
    c?.kill();
  }

  private touch(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    const ms = idleUnloadMs;
    if (ms > 0) {
      this.idleTimer = setTimeout(() => this.kill(), ms);
      this.idleTimer.unref();
    }
  }

  kill(): void {
    if (this.dead) return;
    this.dead = true;
    try {
      this.child.stdin?.write(encodeJson({ t: "shutdown" } satisfies ToWorker));
    } catch {
      /* already gone */
    }
    const k = setTimeout(() => this.child.kill(), 500);
    k.unref();
    this.child.once("exit", () => clearTimeout(k));
    if (WorkerClient.current === this) WorkerClient.current = undefined;
  }

  private fail(e: VoiceError): void {
    for (const p of this.pending.values()) p.reject(e);
    this.pending.clear();
    this.onAsyncError?.(e);
  }

  private onMessage(m: FromWorker): void {
    if (m.t === "partial") {
      this.onPartial?.(m.text);
      return;
    }
    if (m.t === "error" && m.id === undefined) {
      this.onAsyncError?.(new VoiceError(m.code, m.message));
      return;
    }
    const id = "id" in m ? m.id : undefined;
    if (id === undefined) return;
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    if (m.t === "error") p.reject(mapWorkerError(m.code, m.message));
    else p.resolve(m);
  }

  request(msg: { t: string } & Record<string, unknown>, timeoutMs = 120_000): Promise<FromWorker> {
    if (this.dead)
      return Promise.reject(new VoiceError("ENGINE_FAILED", "speech engine is not running"));
    const id = this.nextId++;
    return new Promise<FromWorker>((resolve, reject) => {
      const timer = setTimeout(() => {
        const p = this.pending.get(id);
        this.pending.delete(id);
        p?.reject(new VoiceError("ENGINE_FAILED", `speech engine did not answer (${msg.t})`));
      }, timeoutMs);
      timer.unref();
      this.pending.set(id, {
        resolve: (m) => {
          clearTimeout(timer);
          resolve(m);
          if (this.pending.size === 0) this.setRef(false);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
          if (this.pending.size === 0) this.setRef(false);
        },
      });
      this.setRef(true);
      this.write(encodeJson({ ...msg, id }));
    });
  }

  send(msg: ToWorker): void {
    if (!this.dead) this.write(encodeJson(msg));
  }

  sendAudio(pcm: Int16Array): void {
    if (!this.dead) this.write(encodeAudio(pcm));
  }

  private write(buf: Buffer): void {
    try {
      this.child.stdin?.write(buf);
    } catch {
      /* the exit handler reports it */
    }
  }

  async stats(): Promise<{ rssMb: number; cpuMs: number; pid: number }> {
    const r = await this.request({ t: "stats" }, 5000);
    if (r.t !== "stats") throw new VoiceError("ENGINE_FAILED", "bad stats reply");
    return { rssMb: r.rssMb, cpuMs: r.cpuMs, pid: this.child.pid ?? -1 };
  }

  get pid(): number | undefined {
    return this.child.pid;
  }
}

let idleUnloadMs = 0;
/** Kill the warm worker after this many ms without a session. 0 (default) keeps it for the app's lifetime. */
export function setIdleUnloadMs(ms: number): void {
  idleUnloadMs = Math.max(0, ms);
}

process.once("exit", () => WorkerClient.shutdown());

export function mapWorkerError(code: string, message: string): VoiceError {
  if (
    /Cannot find (module|package)|ERR_MODULE_NOT_FOUND|sherpa-onnx-node/i.test(message) &&
    /find|load/i.test(message)
  ) {
    return new VoiceError(
      "ENGINE_FAILED",
      "The local speech runtime (sherpa-onnx-node) is not installed",
      sherpaInstallHint(),
    );
  }
  if (code === "MODEL_MISSING") {
    return new VoiceError(
      "MODEL_MISSING",
      `A speech model file is missing: ${message}`,
      "Run the voice model download again from /settings.",
    );
  }
  return new VoiceError("ENGINE_FAILED", message);
}

/* ------------------------------------------------------------------ engine */

export class LocalEngine implements SttEngine {
  readonly id = "local" as const;
  private client: WorkerClient | undefined;
  private started = false;
  readonly scratchDir: string;

  constructor(private readonly opts: LocalEngineOptions) {
    this.scratchDir = path.join(opts.modelsDir ?? modelsDir(), ".work");
  }

  /** Loads (or reuses) the models in the warm worker. Safe to call ahead of time to pre-warm. */
  async prepare(): Promise<void> {
    const resolved = resolveLocalModels(this.opts.profile, {
      ...(this.opts.modelsDir ? { dir: this.opts.modelsDir } : {}),
      ...(this.opts.manifest ? { manifest: this.opts.manifest } : {}),
      scratchDir: this.scratchDir,
      ...(this.opts.vocabulary ? { vocabulary: this.opts.vocabulary } : {}),
      ...(this.opts.hotwords !== undefined ? { hotwords: this.opts.hotwords } : {}),
    });
    if (resolved.missing.length > 0 || !resolved.init.stream) {
      throw new VoiceError(
        "MODEL_MISSING",
        `Speech models not installed: ${resolved.missing.join(", ") || "streaming model"}`,
        "Download them from /settings (Voice), or run the voice model download.",
      );
    }
    if (!sherpaResolvable()) {
      throw new VoiceError(
        "ENGINE_FAILED",
        "The local speech runtime (sherpa-onnx-node) is not installed",
        sherpaInstallHint(),
      );
    }
    const client = WorkerClient.get();
    this.client = client;
    const key = JSON.stringify([resolved.init, resolved.hotwordLines, this.opts.threads ?? 1]);
    if (client.initKey !== key) {
      const init = {
        t: "init" as const,
        models: resolved.init,
        scratchDir: this.scratchDir,
        threads: this.opts.threads ?? 1,
        ...(resolved.hotwordLines.length ? { hotwords: resolved.hotwordLines } : {}),
      };
      await client.request(init);
      client.initKey = key;
    }
  }

  async start(): Promise<void> {
    await this.prepare();
    const client = this.client as WorkerClient;
    client.onPartial = (t) => this.opts.handlers?.onPartial(t);
    client.onAsyncError = (e) => this.opts.handlers?.onError(e, true);
    await client.request({ t: "begin", streaming: true });
    this.started = true;
  }

  push(pcm: Int16Array): void {
    this.client?.sendAudio(pcm);
  }

  async finish(): Promise<EngineResult> {
    const client = this.client;
    if (!client || !this.started) throw new VoiceError("ENGINE_FAILED", "engine was not started");
    this.started = false;
    const r = await client.request({ t: "end" });
    client.onPartial = undefined;
    if (r.t !== "final") throw new VoiceError("ENGINE_FAILED", "bad final reply");
    return {
      text: r.text,
      speech: r.speech,
      detail: {
        streamText: r.streamText,
        finalKind: r.finalKind,
        audioSec: r.audioSec,
        ...r.timings,
      },
    };
  }

  cancel(): void {
    this.started = false;
    if (this.client) {
      this.client.onPartial = undefined;
      this.client.send({ t: "cancel", id: 0 });
    }
  }

  /** One-shot decode of captured audio (cloud fallback, tests): VAD trim then the final model. */
  async decodeClip(pcm: Int16Array): Promise<EngineResult> {
    await this.prepare();
    const client = this.client as WorkerClient;
    client.onPartial = undefined;
    await client.request({ t: "begin", streaming: false });
    for (let o = 0; o < pcm.length; o += CHUNK_SAMPLES * 10) {
      client.sendAudio(pcm.subarray(o, Math.min(o + CHUNK_SAMPLES * 10, pcm.length)));
    }
    const r = await client.request({ t: "end" });
    if (r.t !== "final") throw new VoiceError("ENGINE_FAILED", "bad final reply");
    return { text: r.text, speech: r.speech, detail: { audioSec: r.audioSec, ...r.timings } };
  }
}

export function scratchDefault(): string {
  return path.join(os.tmpdir(), "rylow-voice");
}
