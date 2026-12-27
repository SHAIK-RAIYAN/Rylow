/** Plain, short words for what voice says to the person. One line each. */
export interface VoiceErrorLike {
  code: string;
  message: string;
  hint: string;
  fatal?: boolean | undefined;
  retryAfterSec?: number | undefined;
}

const TITLES: Record<string, string> = {
  NO_MIC: "No microphone found",
  MIC_PERMISSION: "Microphone is blocked",
  MIC_BUSY: "Microphone is in use",
  DEVICE_CHANGED: "Microphone changed",
  NO_RECORDER: "No audio recorder",
  MODEL_MISSING: "Voice model missing",
  MODEL_DOWNLOAD_FAILED: "Model download failed",
  ENGINE_FAILED: "Voice engine failed",
  NETWORK: "Cannot reach Deepgram",
  AUTH: "Deepgram key refused",
  RATE_LIMIT: "Deepgram rate limit",
  QUOTA: "Deepgram quota used up",
  TOO_LONG: "Stopped at the time limit",
  SSH_NO_MIC: "No microphone over SSH",
  NOT_IMPLEMENTED: "Engine not available yet",
};

/** Codes where the quickest fix is running the setup again. */
const SETUP_FIXES = new Set(["MODEL_MISSING", "MODEL_DOWNLOAD_FAILED", "ENGINE_FAILED"]);

export interface VoiceErrorText {
  title: string;
  hint: string;
}

/** The title and the one-line hint for a voice error (the engine's own hint, never a key). */
export function describeVoiceError(e: VoiceErrorLike): VoiceErrorText {
  const title = TITLES[e.code] ?? "Voice problem";
  let hint = oneLine(e.hint || e.message);
  if (e.code === "RATE_LIMIT" && e.retryAfterSec !== undefined) {
    hint = `Try again in ${e.retryAfterSec} s. ${hint}`.trim();
  }
  if (e.code === "TOO_LONG") hint = "What you said so far is kept. Hold again to go on.";
  if (SETUP_FIXES.has(e.code) && !/\/voice setup/.test(hint)) {
    hint = `${hint} Run /voice setup.`.trim();
  }
  return { title, hint };
}

/** "Title · hint" as one line. */
export function voiceErrorLine(e: VoiceErrorLike): string {
  const { title, hint } = describeVoiceError(e);
  return hint ? `${title} · ${hint}` : title;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** "1.2 MB/s" from bytes per second. */
export function formatSpeed(bytesPerSec: number): string {
  if (!(bytesPerSec > 0)) return "";
  const mb = bytesPerSec / 1e6;
  return mb >= 0.95
    ? `${mb.toFixed(1)} MB/s`
    : `${Math.max(1, Math.round(bytesPerSec / 1e3))} kB/s`;
}

/** "452 MB" for a byte count. */
export function formatMb(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / 1e6))} MB`;
}
