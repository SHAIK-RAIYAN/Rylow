import fs from "node:fs";
import { VoiceError } from "../types.js";
import type { RecorderKind } from "./types.js";

export type Os = "win32" | "darwin" | "linux";

export function osOf(platform: NodeJS.Platform = process.platform): Os {
  return platform === "win32" ? "win32" : platform === "darwin" ? "darwin" : "linux";
}

export function isWsl(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform !== "linux") return false;
  if (env.WSL_DISTRO_NAME || env.WSL_INTEROP) return true;
  try {
    return /microsoft/i.test(fs.readFileSync("/proc/version", "utf8"));
  } catch {
    return false;
  }
}

/** SSH without forwarded audio has no microphone to open. */
export function isSshSession(env: NodeJS.ProcessEnv = process.env): boolean {
  const ssh = !!(env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY);
  if (!ssh) return false;
  if (env.RYLOW_VOICE_ALLOW_SSH === "1") return false;
  // A forwarded PulseAudio socket makes capture possible over SSH.
  if (env.PULSE_SERVER) return false;
  return true;
}

export function sshNoMic(): VoiceError {
  return new VoiceError(
    "SSH_NO_MIC",
    "Voice input needs a microphone on this machine, and this is an SSH session",
    "Run Rylow on the computer that has the microphone, or forward audio with PULSE_SERVER and set RYLOW_VOICE_ALLOW_SSH=1.",
  );
}

export function installHint(os: Os = osOf(), wsl = isWsl()): string {
  if (os === "win32") {
    return "Install ffmpeg with: winget install Gyan.FFmpeg (then reopen the terminal), or sox.";
  }
  if (os === "darwin") return "Install ffmpeg with: brew install ffmpeg (or: brew install sox).";
  if (wsl) {
    return "Install sox with: sudo apt install sox libsox-fmt-pulse (WSLg provides the audio device).";
  }
  return "Install one of: sudo apt install ffmpeg, sudo apt install sox, or sudo apt install alsa-utils.";
}

export function noRecorder(os: Os = osOf(), wsl = isWsl()): VoiceError {
  return new VoiceError(
    "NO_RECORDER",
    "No audio recorder found (looked for the built-in recorder, ffmpeg, sox and arecord)",
    installHint(os, wsl),
  );
}

export function permissionHint(os: Os = osOf(), wsl = isWsl()): string {
  if (os === "win32") {
    return "Open Settings > Privacy & security > Microphone and turn on microphone access and 'Let desktop apps access your microphone'.";
  }
  if (os === "darwin") {
    return "Open System Settings > Privacy & Security > Microphone, enable your terminal app, then quit it (Cmd+Q) and start it again.";
  }
  if (wsl)
    return "WSL needs WSLg: run 'wsl --update', restart WSL, and check that the Windows microphone is allowed.";
  return "Check that your user can use the sound server (PulseAudio or PipeWire): run 'pactl list short sources'.";
}

export function noMicHint(os: Os = osOf(), wsl = isWsl()): string {
  if (os === "linux" && wsl) {
    return "Enable a microphone in Windows, update WSL ('wsl --update') so WSLg audio works, and install sox: sudo apt install sox libsox-fmt-pulse.";
  }
  if (os === "win32")
    return "Plug in or enable a microphone in Settings > System > Sound > Input, then try again.";
  if (os === "darwin")
    return "Plug in or enable a microphone in System Settings > Sound > Input, then try again.";
  return "Plug in or enable a microphone, and check 'pactl list short sources' lists it.";
}

export const busyHint =
  "Close other apps that use the microphone (calls, recorders) and try again.";

export function permissionDenied(os: Os = osOf(), wsl = isWsl(), detail = ""): VoiceError {
  return new VoiceError(
    "MIC_PERMISSION",
    `The microphone is blocked${detail ? ` (${detail})` : ""}`,
    permissionHint(os, wsl),
  );
}

export function noMic(os: Os = osOf(), wsl = isWsl(), detail = ""): VoiceError {
  return new VoiceError(
    "NO_MIC",
    `No microphone found${detail ? ` (${detail})` : ""}`,
    noMicHint(os, wsl),
  );
}

export function micBusy(detail = ""): VoiceError {
  return new VoiceError(
    "MIC_BUSY",
    `The microphone is in use by another app${detail ? ` (${detail})` : ""}`,
    busyHint,
  );
}

export function deviceChanged(): VoiceError {
  return new VoiceError(
    "DEVICE_CHANGED",
    "The microphone was disconnected or changed while recording",
    "What was captured so far is kept. Check the microphone and press the key again.",
  );
}

const PERMISSION =
  /permission denied|access is denied|not authori[sz]ed|operation not permitted|privacy|tcc|e_accessdenied|0x80070005|requires permission|authorization/i;
const BUSY =
  /device or resource busy|resource busy|already in use|in use by another|sharing violation|device is busy|could not lock|exclusive/i;
const NO_DEVICE =
  /no such (audio )?device|could not find (audio|any|a)|cannot find card|no audio (capture )?devices?|unknown input format|no default (audio )?(input|source|device)|device not found|no such file or directory|cannot open audio device|couldn't open|failed to open|no microphone|not found|connection refused|can't open|input\/output error|unable to find/i;

/**
 * Maps a failed recorder process (its stderr and exit code) to a VoiceError.
 * `started`: audio had been flowing, so an exit means the device went away.
 */
export function mapRecorderFailure(
  kind: RecorderKind,
  stderr: string,
  opts: { started: boolean; os?: Os; wsl?: boolean } = { started: false },
): VoiceError {
  const os = opts.os ?? osOf();
  const wsl = opts.wsl ?? isWsl();
  const text = stderr.trim();
  const tail = text.split("\n").filter(Boolean).slice(-1)[0]?.slice(0, 160) ?? "";
  if (PERMISSION.test(text)) return permissionDenied(os, wsl, tail);
  if (BUSY.test(text)) return micBusy(tail);
  if (opts.started) return deviceChanged();
  if (NO_DEVICE.test(text) || text === "")
    return noMic(os, wsl, kind === "ffmpeg" || text === "" ? "" : tail);
  return new VoiceError(
    "ENGINE_FAILED",
    `The ${kind} recorder failed: ${tail || "unknown error"}`,
    "Try another recorder: install ffmpeg or sox, or check the microphone in your system settings.",
  );
}
