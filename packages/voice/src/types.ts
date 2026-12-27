/** Public types of @rylow/voice. */

export type VoiceState = "idle" | "starting" | "listening" | "finalizing" | "error";

export type VoiceErrorCode =
  | "NO_MIC"
  | "MIC_PERMISSION"
  | "MIC_BUSY"
  | "DEVICE_CHANGED"
  | "NO_RECORDER"
  | "MODEL_MISSING"
  | "MODEL_DOWNLOAD_FAILED"
  | "ENGINE_FAILED"
  | "NETWORK"
  | "AUTH"
  | "RATE_LIMIT"
  | "QUOTA"
  | "TOO_LONG"
  | "SSH_NO_MIC"
  | "NOT_IMPLEMENTED";

export interface VoiceErrorInfo {
  code: VoiceErrorCode;
  message: string;
  /** One short, actionable line for the person (what to do next). */
  hint: string;
  /**
   * true: the session cannot continue and moved to state "error".
   * false: a degraded notice (for example "cloud lost, using local"); the session goes on.
   */
  fatal: boolean;
  /** RATE_LIMIT: seconds to wait, when the server said so. */
  retryAfterSec?: number;
}

export class VoiceError extends Error {
  readonly code: VoiceErrorCode;
  readonly hint: string;
  readonly retryAfterSec: number | undefined;
  constructor(code: VoiceErrorCode, message: string, hint = "", retryAfterSec?: number) {
    super(message);
    this.name = "VoiceError";
    this.code = code;
    this.hint = hint;
    this.retryAfterSec = retryAfterSec;
  }
  toInfo(fatal = true): VoiceErrorInfo {
    const info: VoiceErrorInfo = {
      code: this.code,
      message: this.message,
      hint: this.hint,
      fatal,
    };
    if (this.retryAfterSec !== undefined) info.retryAfterSec = this.retryAfterSec;
    return info;
  }
}

export type VoiceEngineId = "local" | "deepgram" | "elevenlabs" | "soniox";
export type VoiceProfile = "light" | "standard" | "quality";
export type VoiceLanguage = "en" | "en-IN" | "en-GB" | "en-US";

export type VocabSource =
  | "custom"
  | "model"
  | "project"
  | "branch"
  | "dependency"
  | "static"
  | "file"
  | "symbol";

/** A dictation term with the forms an engine and the corrector need. */
export interface VocabTerm {
  /** Canonical written form: `parseConfig`, `Next.js`, `PostgreSQL`. */
  text: string;
  /** Spoken words an engine can match: `parse config`, `next js`. */
  spoken: string;
  source: VocabSource;
  /** Higher is more important. */
  weight: number;
  /** Extra spoken spellings that map to `text` (`kwen`, `k w e n`). */
  aliases?: string[];
}

export interface Vocabulary {
  terms: VocabTerm[];
  /** Workspace-relative file paths (forward slashes) for path validation. */
  files: string[];
}

export interface CorrectionRecord {
  from: string;
  to: string;
  kind: "spoken-form" | "term" | "acronym" | "path" | "filler" | "casing";
}

export interface FinalMeta {
  /** Engine text before any post-processing. */
  raw: string;
  corrections: CorrectionRecord[];
  /** Which engine produced the text (`local`, `deepgram`, ...). */
  engine: string;
  /** true when the cloud engine failed and the local decoder produced the text. */
  fellBackToLocal: boolean;
  /** Milliseconds from stop() to the final text. */
  finalLatencyMs: number;
  /** Milliseconds from start() to the first partial, or null. */
  firstPartialMs: number | null;
  /** Seconds of audio captured. */
  audioSec: number;
  /** true when the recording was cut at the maximum length. */
  truncated: boolean;
}

export interface VoiceEvents {
  partial: (text: string) => void;
  final: (text: string, meta: FinalMeta) => void;
  level: (level: number) => void;
  state: (state: VoiceState) => void;
  error: (error: VoiceErrorInfo) => void;
}

export interface VoiceSession {
  readonly state: VoiceState;
  start(): Promise<void>;
  /** Stops capture, finalizes, and resolves with the final transcript ("" for no speech). */
  stop(): Promise<string>;
  /** Drops everything captured; no final event. */
  cancel(): void;
  on<K extends keyof VoiceEvents>(event: K, listener: VoiceEvents[K]): () => void;
  off<K extends keyof VoiceEvents>(event: K, listener: VoiceEvents[K]): void;
}

/** Credential lookup supplied by the host (the CLI credential manager). Never logged. */
export type VoiceCredentialProvider = (
  engine: Exclude<VoiceEngineId, "local">,
) => Promise<string | undefined> | string | undefined;

export interface DownloadProgress {
  modelId: string;
  label: string;
  phase: "skip" | "download" | "verify" | "extract" | "done";
  receivedBytes: number;
  totalBytes: number;
  overallReceivedBytes: number;
  overallTotalBytes: number;
  bytesPerSec: number;
}
