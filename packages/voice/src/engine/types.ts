import type { VoiceEngineId, VoiceError } from "../types.js";

export interface EngineResult {
  /** Text before post-correction. "" when no speech was found. */
  text: string;
  /** false: the engine heard no speech (not an error). */
  speech: boolean;
  /** Free-form engine details for logs and the CLI's /voice test (no secrets). */
  detail?: Record<string, unknown>;
}

export interface EngineHandlers {
  onPartial: (text: string) => void;
  /** fatal: the engine cannot continue. Non-fatal: a degraded notice (e.g. cloud lost). */
  onError: (error: VoiceError, fatal: boolean) => void;
}

/** What a speech engine looks like to the session. */
export interface SttEngine {
  readonly id: VoiceEngineId;
  /** Load or connect. Audio pushed before this resolves is the caller's to buffer. */
  start(): Promise<void>;
  /** 16 kHz mono s16le. Never blocks. */
  push(pcm: Int16Array): void;
  /** Finish the utterance and return the final text. */
  finish(): Promise<EngineResult>;
  /** Drop the utterance. */
  cancel(): void;
}
