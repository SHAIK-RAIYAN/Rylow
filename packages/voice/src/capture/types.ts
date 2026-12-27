import type { VoiceError } from "../types.js";

export type RecorderKind = "pvrecorder" | "ffmpeg" | "sox" | "arecord" | "file";

/** 100 ms of 16 kHz audio. */
export const FRAME_SAMPLES = 1600;
export const SAMPLE_RATE = 16000;

export interface AudioDevice {
  /** Opaque id to pass back as `deviceId` (an index for pvrecorder, a name for ffmpeg). */
  id: string;
  name: string;
  isDefault?: boolean;
}

export interface RecorderHandlers {
  /** One 100 ms frame of 16 kHz mono s16le. */
  onFrame: (pcm: Int16Array) => void;
  /** The recorder failed or lost the device. The recorder is finished after this. */
  onError: (error: VoiceError) => void;
  /** The source ended on its own (a file). */
  onEnd?: () => void;
}

export interface Recorder {
  readonly kind: RecorderKind;
  /** Resolves once audio is flowing (or failed to open: rejects with a VoiceError). */
  start(handlers: RecorderHandlers): Promise<void>;
  /** Stops capture and releases the device. Safe to call twice. */
  stop(): Promise<void>;
}
