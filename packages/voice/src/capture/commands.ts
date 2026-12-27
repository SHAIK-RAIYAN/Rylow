import { execFile, spawnSync } from "node:child_process";
import type { Os } from "./errors.js";
import { osOf } from "./errors.js";
import type { ProcessSpec } from "./process-recorder.js";
import type { AudioDevice, RecorderKind } from "./types.js";

const RAW_OUT = ["-ac", "1", "-ar", "16000", "-f", "s16le"];

/** Parses `ffmpeg -list_devices true -f dshow -i dummy` (Windows) stderr. */
export function parseDshowDevices(stderr: string): AudioDevice[] {
  const out: AudioDevice[] = [];
  let inAudio = false;
  for (const line of stderr.split(/\r?\n/)) {
    if (/DirectShow audio devices/i.test(line)) {
      inAudio = true;
      continue;
    }
    if (/DirectShow video devices/i.test(line)) {
      inAudio = false;
      continue;
    }
    if (/Alternative name/i.test(line)) continue;
    const typed = /"([^"]+)"\s+\(audio\)/.exec(line);
    if (typed?.[1]) {
      out.push({ id: typed[1], name: typed[1], isDefault: out.length === 0 });
      continue;
    }
    if (inAudio) {
      const m = /\]\s+"([^"]+)"\s*$/.exec(line);
      if (m?.[1]) out.push({ id: m[1], name: m[1], isDefault: out.length === 0 });
    }
  }
  return out;
}

/** Parses `ffmpeg -f avfoundation -list_devices true -i ""` (macOS) stderr. */
export function parseAvfoundationDevices(stderr: string): AudioDevice[] {
  const out: AudioDevice[] = [];
  let inAudio = false;
  for (const line of stderr.split(/\r?\n/)) {
    if (/AVFoundation audio devices/i.test(line)) {
      inAudio = true;
      continue;
    }
    if (/AVFoundation video devices/i.test(line)) {
      inAudio = false;
      continue;
    }
    if (!inAudio) continue;
    const m = /\[(\d+)\]\s+(.+)$/.exec(line);
    if (m?.[1] && m[2]) out.push({ id: m[1], name: m[2].trim(), isDefault: out.length === 0 });
  }
  return out;
}

/** Parses `arecord -l`. */
export function parseArecordDevices(stdout: string): AudioDevice[] {
  const out: AudioDevice[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^card (\d+): ([^,]+), device (\d+): (.+)$/.exec(line.trim());
    if (m) {
      out.push({
        id: `plughw:${m[1]},${m[3]}`,
        name: `${m[2]} - ${m[4]}`.trim(),
        isDefault: out.length === 0,
      });
    }
  }
  return out;
}

export function ffmpegSpec(os: Os, deviceId: string | undefined): ProcessSpec {
  const common = [
    "-hide_banner",
    "-loglevel",
    "error",
    "-nostdin",
    "-fflags",
    "nobuffer",
    "-flags",
    "low_delay",
  ];
  let input: string[];
  if (os === "win32")
    input = ["-f", "dshow", "-audio_buffer_size", "50", "-i", `audio=${deviceId ?? ""}`];
  else if (os === "darwin") input = ["-f", "avfoundation", "-i", `:${deviceId ?? "0"}`];
  else input = ["-f", "pulse", "-i", deviceId ?? "default"];
  return {
    kind: "ffmpeg",
    command: "ffmpeg",
    args: [...common, ...input, ...RAW_OUT, "pipe:1"],
    os,
  };
}

export function soxSpec(os: Os, deviceId: string | undefined): ProcessSpec {
  const args = [
    "-q",
    "-r",
    "16000",
    "-c",
    "1",
    "-b",
    "16",
    "-e",
    "signed-integer",
    "-t",
    "raw",
    "-",
  ];
  if (os === "win32")
    return {
      kind: "sox",
      command: "sox",
      args: ["-q", "-t", "waveaudio", deviceId ?? "-d", ...args.slice(1)],
      os,
    };
  return {
    kind: "sox",
    command: "rec",
    args: [...(deviceId ? ["-d", deviceId] : []), ...args],
    os,
  };
}

export function arecordSpec(deviceId: string | undefined): ProcessSpec {
  return {
    kind: "arecord",
    command: "arecord",
    args: [
      "-q",
      ...(deviceId ? ["-D", deviceId] : []),
      "-f",
      "S16_LE",
      "-r",
      "16000",
      "-c",
      "1",
      "-t",
      "raw",
    ],
    os: "linux",
  };
}

/**
 * Is `cmd` runnable? `args` should be a harmless flag such as `-version`.
 * Blocks the event loop (up to 4 s).
 * @deprecated Use commandWorksAsync; nothing on the interactive path may block.
 */
export function commandWorks(cmd: string, args: string[]): boolean {
  try {
    const r = spawnSync(cmd, args, { stdio: "ignore", timeout: 4000, windowsHide: true });
    return r.error === undefined && (r.status === 0 || r.status === 1);
  } catch {
    return false;
  }
}

/**
 * Blocks the event loop (up to 6 s).
 * @deprecated Use listProcessDevicesAsync.
 */
export function listProcessDevices(kind: RecorderKind, os: Os = osOf()): AudioDevice[] {
  try {
    if (kind === "ffmpeg") {
      if (os === "win32") {
        const r = spawnSync(
          "ffmpeg",
          ["-hide_banner", "-list_devices", "true", "-f", "dshow", "-i", "dummy"],
          {
            encoding: "utf8",
            timeout: 6000,
            windowsHide: true,
          },
        );
        return parseDshowDevices(`${r.stderr ?? ""}`);
      }
      if (os === "darwin") {
        const r = spawnSync(
          "ffmpeg",
          ["-hide_banner", "-f", "avfoundation", "-list_devices", "true", "-i", ""],
          {
            encoding: "utf8",
            timeout: 6000,
          },
        );
        return parseAvfoundationDevices(`${r.stderr ?? ""}`);
      }
      return [{ id: "default", name: "default (PulseAudio/PipeWire)", isDefault: true }];
    }
    if (kind === "arecord") {
      const r = spawnSync("arecord", ["-l"], { encoding: "utf8", timeout: 4000 });
      return parseArecordDevices(`${r.stdout ?? ""}`);
    }
  } catch {
    /* fall through */
  }
  return [];
}

interface RunResult {
  error: boolean;
  status: number | undefined;
  stdout: string;
  stderr: string;
}

/** Runs a command without blocking the event loop. Never rejects. */
function run(
  cmd: string,
  args: string[],
  timeout: number,
  windowsHide: boolean,
): Promise<RunResult> {
  return new Promise((resolve) => {
    try {
      execFile(
        cmd,
        args,
        { encoding: "utf8", timeout, windowsHide, maxBuffer: 4 * 1024 * 1024 },
        (err, stdout, stderr) => {
          const out = `${stdout ?? ""}`;
          const errText = `${stderr ?? ""}`;
          if (!err) return resolve({ error: false, status: 0, stdout: out, stderr: errText });
          const code = (err as NodeJS.ErrnoException).code;
          if (typeof code === "number" && !(err as { killed?: boolean }).killed)
            return resolve({ error: false, status: code, stdout: out, stderr: errText });
          resolve({ error: true, status: undefined, stdout: out, stderr: errText });
        },
      );
    } catch {
      resolve({ error: true, status: undefined, stdout: "", stderr: "" });
    }
  });
}

/** Async twin of commandWorks: same timeout and verdict, never blocks the UI. */
export async function commandWorksAsync(cmd: string, args: string[]): Promise<boolean> {
  const r = await run(cmd, args, 4000, true);
  return !r.error && (r.status === 0 || r.status === 1);
}

/** Async twin of listProcessDevices: same commands, timeouts and parsing. */
export async function listProcessDevicesAsync(
  kind: RecorderKind,
  os: Os = osOf(),
): Promise<AudioDevice[]> {
  try {
    if (kind === "ffmpeg") {
      if (os === "win32") {
        const r = await run(
          "ffmpeg",
          ["-hide_banner", "-list_devices", "true", "-f", "dshow", "-i", "dummy"],
          6000,
          true,
        );
        return parseDshowDevices(r.stderr);
      }
      if (os === "darwin") {
        const r = await run(
          "ffmpeg",
          ["-hide_banner", "-f", "avfoundation", "-list_devices", "true", "-i", ""],
          6000,
          false,
        );
        return parseAvfoundationDevices(r.stderr);
      }
      return [{ id: "default", name: "default (PulseAudio/PipeWire)", isDefault: true }];
    }
    if (kind === "arecord") {
      const r = await run("arecord", ["-l"], 4000, false);
      return parseArecordDevices(r.stdout);
    }
  } catch {
    /* fall through */
  }
  return [];
}
