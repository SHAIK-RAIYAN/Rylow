import { Worker } from "node:worker_threads";
import { loadNative } from "../native.js";
import { VoiceError } from "../types.js";
import { captureWorkerFile } from "../workers.js";
import { deviceChanged, micBusy, noMic, permissionDenied } from "./errors.js";
import { type AudioDevice, FRAME_SAMPLES, type Recorder, type RecorderHandlers } from "./types.js";

type PvModule = { PvRecorder: { getAvailableDevices(): string[] } };

function loadModule(): PvModule | undefined {
  try {
    return loadNative<PvModule>("@picovoice/pvrecorder-node");
  } catch {
    return undefined;
  }
}

/** Is the optional capture module installed and loadable here? */
export function pvrecorderAvailable(): boolean {
  return loadModule() !== undefined;
}

export function listPvDevices(): AudioDevice[] {
  const mod = loadModule();
  if (!mod) return [];
  try {
    return mod.PvRecorder.getAvailableDevices().map((name, i) => ({
      id: String(i),
      name,
      isDefault: i === 0,
    }));
  } catch {
    return [];
  }
}

export function mapPvError(code: string, message: string): VoiceError {
  if (/permission|denied|access|not authori/i.test(message))
    return permissionDenied(undefined, undefined, message.slice(0, 120));
  if (/busy|in use|exclusive/i.test(message)) return micBusy(message.slice(0, 120));
  if (code === "READ") return deviceChanged();
  if (/invalid|device|backend|init|no .*found|failed/i.test(message)) {
    return noMic(undefined, undefined, message.slice(0, 120));
  }
  return new VoiceError(
    "ENGINE_FAILED",
    `The built-in recorder failed: ${message.slice(0, 160)}`,
    "Install ffmpeg or sox as a fallback recorder.",
  );
}

/**
 * @picovoice/pvrecorder-node (Apache-2.0, no AccessKey needed) in a worker thread:
 * its read call blocks until a frame arrives, which would freeze the UI on the main thread.
 */
export class PvRecorder implements Recorder {
  readonly kind = "pvrecorder" as const;
  private worker: Worker | undefined;
  private stopping = false;
  private exited = false;

  constructor(private readonly deviceId?: string) {}

  start(h: RecorderHandlers): Promise<void> {
    const file = captureWorkerFile();
    return new Promise<void>((resolve, reject) => {
      let started = false;
      const worker = new Worker(file, {
        workerData: {
          deviceIndex: this.deviceId === undefined ? -1 : Number(this.deviceId),
          frameLength: FRAME_SAMPLES,
        },
      });
      this.worker = worker;
      worker.on(
        "message",
        (m: { type: string; buf?: ArrayBuffer; code?: string; message?: string }) => {
          if (m.type === "started") {
            started = true;
            resolve();
          } else if (m.type === "frame" && m.buf) {
            h.onFrame(new Int16Array(m.buf));
          } else if (m.type === "error") {
            const err =
              m.code === "MODULE"
                ? new VoiceError(
                    "NO_RECORDER",
                    "The built-in recorder (pvrecorder) could not be loaded",
                    "",
                  )
                : mapPvError(m.code ?? "", m.message ?? "");
            if (!started) reject(err);
            else if (!this.stopping) h.onError(err);
          }
        },
      );
      worker.on("error", (e: Error) => {
        const err = mapPvError("OPEN", e.message);
        if (!started) reject(err);
        else if (!this.stopping) h.onError(err);
      });
      worker.on("exit", () => {
        this.exited = true;
        if (!started)
          reject(
            new VoiceError("NO_RECORDER", "The built-in recorder exited before it started", ""),
          );
        else if (!this.stopping) h.onError(deviceChanged());
      });
    });
  }

  async stop(): Promise<void> {
    const w = this.worker;
    if (!w || this.stopping) return;
    this.stopping = true;
    if (this.exited) return;
    await new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        void w.terminate().then(() => resolve());
      }, 1000);
      t.unref();
      w.once("exit", () => {
        clearTimeout(t);
        resolve();
      });
      w.postMessage("stop");
    });
  }
}
