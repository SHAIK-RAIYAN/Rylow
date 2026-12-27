// @rylow/voice public API. Load it lazily with a dynamic import (see cli/src/runtime/voice-loader.ts).
// Importing this module loads no native code; native modules load on first use.

export { installHint } from "./capture/errors.js";
export { FileRecorder } from "./capture/file.js";
export type { RecorderProbe } from "./capture/probe.js";
export {
  listInputDevices,
  listInputDevicesAsync,
  probeRecorders,
  probeRecordersAsync,
  resetProbeCache,
} from "./capture/probe.js";
export type { AudioDevice, RecorderKind } from "./capture/types.js";
export type { EnsureModelsOptions, EnsureModelsResult, InstalledModel } from "./download.js";
export { ensureModels, installedModels, isInstalled, sha256File } from "./download.js";
export { setIdleUnloadMs } from "./engine/local.js";
export type { ModelEntry, ModelRole, ProfileSpec } from "./manifest.js";
export { getModel, MODELS, PROFILES, profileModels } from "./manifest.js";
export { loadNative, resolveNative, runtimeDir } from "./native.js";
export { modelsDir } from "./paths.js";
export type { VoiceSessionOptions } from "./session.js";
export { createVoiceSession } from "./session.js";
export type { PrepareOptions, VoiceStatus, VoiceStatusOptions } from "./status.js";
export { prepareVoice, shutdownVoice, voiceStatus, voiceStatusAsync } from "./status.js";
export * from "./types.js";
export type { BuildVocabularyExtras } from "./vocab/build.js";
export { buildVocabulary, splitIdentifier, vocabularyFromTerms } from "./vocab/build.js";
export type { PostCorrectOptions, PostCorrectResult } from "./vocab/correct.js";
export { postCorrect } from "./vocab/correct.js";
export {
  deepgramKeyterms,
  elevenLabsKeyterms,
  promptTerms,
  sherpaHotwords,
  sonioxContext,
} from "./vocab/limits.js";
