import { type ChildProcess, spawn } from "node:child_process";
import { VoiceError } from "../types.js";
import { mapRecorderFailure, type Os, osOf } from "./errors.js";
import { FRAME_SAMPLES, type Recorder, type RecorderHandlers, type RecorderKind } from "./types.js";

const FRAME_BYTES = FRAME_SAMPLES * 2;

/** Cuts a byte stream of s16le into exact 100 ms frames. */
export class FrameChunker {
  private buf: Buffer = Buffer.alloc(0);
  constructor(private readonly emit: (pcm: Int16Array) => void) {}

  push(chunk: Buffer): void {
    this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk]);
    while (this.buf.length >= FRAME_BYTES) {
      const frame = new Int16Array(FRAME_SAMPLES);
      for (let i = 0; i < FRAME_SAMPLES; i++) frame[i] = this.buf.readInt16LE(i * 2);
      this.buf = this.buf.subarray(FRAME_BYTES);
      this.emit(frame);
    }
  }
}

export interface ProcessSpec {
  kind: RecorderKind;
  command: string;
  args: string[];
  /** Windows/macOS/Linux label used in error hints. */
  os?: Os;
}

/**
 * Runs a command that writes 16 kHz mono s16le to stdout (ffmpeg, sox rec, arecord) and
 * turns it into 100 ms frames. Failures are mapped from stderr to VoiceError codes.
 */
export class ProcessRecorder implements Recorder {
  readonly kind: RecorderKind;
  private child: ChildProcess | undefined;
  private stderr = "";
  private stopping = false;
  private gotAudio = false;
  private startTimer: NodeJS.Timeout | undefined;

  constructor(private readonly spec: ProcessSpec) {
    this.kind = spec.kind;
  }

  start(h: RecorderHandlers): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const settle = (err?: VoiceError) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve();
      };
      let child: ChildProcess;
      try {
        child = spawn(this.spec.command, this.spec.args, {
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        });
      } catch (e) {
        settle(
          mapRecorderFailure(this.kind, (e as Error).message, {
            started: false,
            os: this.spec.os ?? osOf(),
          }),
        );
        return;
      }
      this.child = child;
      const chunker = new FrameChunker((pcm) => {
        if (!this.gotAudio) {
          this.gotAudio = true;
          settle();
        }
        h.onFrame(pcm);
      });
      child.stdout?.on("data", (d: Buffer) => chunker.push(d));
      child.stderr?.on("data", (d: Buffer) => {
        this.stderr = (this.stderr + String(d)).slice(-4000);
      });
      child.on("error", (e) => {
        const err =
          (e as NodeJS.ErrnoException).code === "ENOENT"
            ? new VoiceError("NO_RECORDER", `${this.spec.command} is not installed`, "")
            : mapRecorderFailure(this.kind, e.message, {
                started: this.gotAudio,
                os: this.spec.os ?? osOf(),
              });
        if (!settled) settle(err);
        else if (!this.stopping) h.onError(err);
      });
      child.on("exit", (code) => {
        if (this.stopping) {
          settle();
          return;
        }
        const err = mapRecorderFailure(this.kind, this.stderr, {
          started: this.gotAudio,
          os: this.spec.os ?? osOf(),
        });
        if (!settled) settle(err);
        else h.onError(err);
        void code;
      });
      // A recorder that stays silent for 5 s never opened the device.
      const t = setTimeout(() => {
        this.startTimer = undefined;
        if (!settled) {
          settle(
            mapRecorderFailure(this.kind, this.stderr, {
              started: false,
              os: this.spec.os ?? osOf(),
            }),
          );
          this.child?.kill();
        }
      }, 5000);
      t.unref();
      this.startTimer = t;
    });
  }

  async stop(): Promise<void> {
    const child = this.child;
    if (!child || this.stopping) return;
    this.stopping = true;
    if (this.startTimer) clearTimeout(this.startTimer);
    await new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null || child.killed) return resolve();
      const t = setTimeout(() => {
        child.kill("SIGKILL");
        resolve();
      }, 1500);
      t.unref();
      child.once("exit", () => {
        clearTimeout(t);
        resolve();
      });
      // ffmpeg/sox flush cleanly on SIGINT/SIGTERM; on Windows kill() terminates.
      child.kill();
    });
  }
}
