/** JSON messages between the parent process and the engine worker (types only). */

export type FinalKind = "moonshine" | "parakeet" | "stream";

export interface WorkerInit {
  t: "init";
  id: number;
  models: {
    vad?: { model: string };
    stream?: {
      dir: string;
      encoder: string;
      decoder: string;
      joiner: string;
      tokens: string;
      /** Generated from bpe.model; enables hotwords. */
      bpeVocab?: string;
    };
    punct?: { model: string; bpeVocab: string };
    final?: { kind: Exclude<FinalKind, "stream">; dir: string; files: Record<string, string> };
  };
  /** sherpa hotword lines (`PARSE CONFIG :1.5`). Needs modified beam search; rebuilds the recognizer when changed. */
  hotwords?: string[];
  /** Directory for the generated hotwords file and bpe.vocab. */
  scratchDir: string;
  /** ONNX Runtime threads. Always 1 unless a caller overrides it: more threads spin at idle. */
  threads: number;
}

export type ToWorker =
  | WorkerInit
  | { t: "begin"; id: number; streaming: boolean }
  | { t: "end"; id: number }
  | { t: "cancel"; id: number }
  | { t: "stats"; id: number }
  | { t: "shutdown" };

export interface FinalTimings {
  /** After the last audio frame: streaming flush. */
  flushMs: number;
  vadMs: number;
  decodeMs: number;
  totalMs: number;
}

export type FromWorker =
  | { t: "ready"; id: number; loadMs: Record<string, number>; rssMb: number }
  | { t: "began"; id: number }
  | { t: "partial"; text: string; ms: number }
  | {
      t: "final";
      id: number;
      text: string;
      streamText: string;
      speech: boolean;
      audioSec: number;
      finalKind: FinalKind;
      timings: FinalTimings;
    }
  | { t: "stats"; id: number; rssMb: number; cpuMs: number }
  | { t: "error"; id?: number; code: "MODEL_MISSING" | "ENGINE_FAILED"; message: string };
