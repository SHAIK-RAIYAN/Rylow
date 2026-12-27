import {
  type Vocabulary,
  type VoiceEngineId,
  VoiceError,
  type VoiceLanguage,
} from "../../types.js";
import type { EngineHandlers, SttEngine } from "../types.js";
import { DeepgramEngine, type WsCtor } from "./deepgram.js";

export interface CloudEngineOptions {
  apiKey: string;
  language: VoiceLanguage;
  vocabulary?: Vocabulary;
  handlers: EngineHandlers;
  /** Test seams. */
  endpoint?: string;
  WebSocket?: WsCtor;
}

/** Engines that are implemented. ElevenLabs Scribe and Soniox are recorded in KNOWN_ISSUES.md. */
export const IMPLEMENTED_CLOUD: readonly Exclude<VoiceEngineId, "local">[] = ["deepgram"];

export function createCloudEngine(
  id: Exclude<VoiceEngineId, "local">,
  opts: CloudEngineOptions,
): SttEngine {
  if (id === "deepgram") {
    return new DeepgramEngine({
      apiKey: opts.apiKey,
      language: opts.language,
      handlers: opts.handlers,
      ...(opts.vocabulary ? { vocabulary: opts.vocabulary } : {}),
      ...(opts.endpoint ? { endpoint: opts.endpoint } : {}),
      ...(opts.WebSocket ? { WebSocket: opts.WebSocket } : {}),
    });
  }
  throw new VoiceError(
    "NOT_IMPLEMENTED",
    `The ${id === "elevenlabs" ? "ElevenLabs Scribe" : "Soniox"} voice engine is not implemented yet`,
    "Use Deepgram or the local engine for now.",
  );
}
