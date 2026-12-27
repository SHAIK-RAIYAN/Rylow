import { VoiceError } from "../types.js";
import { arecordSpec, commandWorks, ffmpegSpec, listProcessDevices, soxSpec } from "./commands.js";
import { isSshSession, noRecorder, type Os, osOf, sshNoMic } from "./errors.js";
import { ProcessRecorder } from "./process-recorder.js";
import { listPvDevices, PvRecorder, pvrecorderAvailable } from "./pvrecorder.js";
import type { AudioDevice, Recorder, RecorderKind } from "./types.js";

export interface RecorderProbe {
  kind: RecorderKind;
  available: boolean;
  detail: string;
}

export interface ProbeOptions {
  os?: Os;
  env?: NodeJS.ProcessEnv;
  /** Test seam: which commands/modules exist. */
  has?: { pvrecorder?: boolean; ffmpeg?: boolean; sox?: boolean; arecord?: boolean };
}

/** Order of preference. */
export const LADDER: readonly RecorderKind[] = ["pvrecorder", "ffmpeg", "sox", "arecord"];

let cache: { at: number; result: RecorderProbe[] } | undefined;

/** Which capture back ends exist on this machine. Cached for 30 s. */
export function probeRecorders(opts: ProbeOptions = {}): RecorderProbe[] {
  const os = opts.os ?? osOf();
  if (!opts.has && cache && Date.now() - cache.at < 30_000) return cache.result;
  const has = opts.has ?? {};
  const pv = has.pvrecorder ?? pvrecorderAvailable();
  const ff = has.ffmpeg ?? commandWorks("ffmpeg", ["-version"]);
  const sox =
    has.sox ??
    (os === "win32"
      ? commandWorks("sox", ["--version"])
      : commandWorks("rec", ["--version"]) || commandWorks("sox", ["--version"]));
  const ar = has.arecord ?? (os === "linux" ? commandWorks("arecord", ["--version"]) : false);
  const result: RecorderProbe[] = [
    {
      kind: "pvrecorder",
      available: pv,
      detail: pv ? "built-in (@picovoice/pvrecorder-node)" : "optional module not installed",
    },
    { kind: "ffmpeg", available: ff, detail: ff ? "ffmpeg found" : "ffmpeg not found" },
    { kind: "sox", available: sox, detail: sox ? "sox/rec found" : "sox not found" },
    {
      kind: "arecord",
      available: ar,
      detail: ar ? "arecord found" : os === "linux" ? "arecord not found" : "Linux only",
    },
  ];
  if (!opts.has) cache = { at: Date.now(), result };
  return result;
}

export function resetProbeCache(): void {
  cache = undefined;
}

export function createRecorderOfKind(
  kind: RecorderKind,
  os: Os,
  deviceId: string | undefined,
): Recorder {
  switch (kind) {
    case "pvrecorder":
      return new PvRecorder(deviceId);
    case "ffmpeg":
      return new ProcessRecorder(ffmpegSpec(os, deviceId ?? defaultDeviceFor("ffmpeg", os)));
    case "sox":
      return new ProcessRecorder(soxSpec(os, deviceId));
    case "arecord":
      return new ProcessRecorder(arecordSpec(deviceId));
    default:
      throw new Error(`cannot create a ${kind} recorder here`);
  }
}

function defaultDeviceFor(kind: RecorderKind, os: Os): string | undefined {
  if (kind === "ffmpeg" && os === "win32") return listProcessDevices("ffmpeg", os)[0]?.id;
  return undefined;
}

/** The first available recorder in ladder order, optionally preferring one kind. */
export function pickRecorderKinds(
  opts: ProbeOptions & { prefer?: RecorderKind } = {},
): RecorderKind[] {
  const probes = probeRecorders(opts);
  const order = opts.prefer
    ? [opts.prefer, ...LADDER.filter((k) => k !== opts.prefer)]
    : [...LADDER];
  return order.filter((k) => probes.find((p) => p.kind === k)?.available);
}

/**
 * Starts the first recorder that works. Falls down the ladder when one cannot open
 * (module missing, no such back end); stops on a permission or no-microphone error
 * because the next back end would meet the same wall.
 */
export async function startRecorder(
  handlers: Parameters<Recorder["start"]>[0],
  opts: ProbeOptions & {
    prefer?: RecorderKind;
    deviceId?: string;
    /** Test seam. */
    create?: typeof createRecorderOfKind;
  } = {},
): Promise<Recorder> {
  const env = opts.env ?? process.env;
  const os = opts.os ?? osOf();
  if (isSshSession(env)) throw sshNoMic();
  const kinds = pickRecorderKinds(opts);
  if (kinds.length === 0) throw noRecorder(os);
  let last: VoiceError | undefined;
  for (const kind of kinds) {
    const rec = (opts.create ?? createRecorderOfKind)(kind, os, opts.deviceId);
    try {
      await rec.start(handlers);
      return rec;
    } catch (e) {
      await rec.stop().catch(() => {});
      const err =
        e instanceof VoiceError ? e : new VoiceError("ENGINE_FAILED", (e as Error).message);
      last = err;
      if (err.code === "NO_RECORDER" || err.code === "ENGINE_FAILED") continue; // try the next rung
      throw err; // NO_MIC, MIC_PERMISSION, MIC_BUSY: another back end will not help
    }
  }
  throw last ?? noRecorder(os);
}

export function listInputDevices(
  opts: { os?: Os; prefer?: RecorderKind } = {},
): { kind: RecorderKind; devices: AudioDevice[] } | undefined {
  const os = opts.os ?? osOf();
  for (const kind of pickRecorderKinds({ os, ...(opts.prefer ? { prefer: opts.prefer } : {}) })) {
    const devices = kind === "pvrecorder" ? listPvDevices() : listProcessDevices(kind, os);
    if (devices.length > 0 || kind === "pvrecorder") return { kind, devices };
  }
  return undefined;
}
