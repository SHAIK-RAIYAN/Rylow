/**
 * Lazy loader for the optional voice package (`@rylow/voice`).
 *
 * The CLI never imports voice at startup. Anything that wants voice calls `loadVoice()`
 * the first time the person turns it on. The voice code is bundled into its own chunk;
 * its native dependencies (sherpa-onnx-node, @picovoice/pvrecorder-node) are optional and
 * resolved at run time, so a machine without them still starts Rylow and gets a plain
 * "voice unavailable" result instead of a crash.
 */
export type VoiceModule = typeof import("@rylow/voice");

export type VoiceLoadResult =
  | { ok: true; voice: VoiceModule }
  | { ok: false; reason: string; hint: string };

let cached: Promise<VoiceLoadResult> | undefined;

export function loadVoice(
  importer: () => Promise<VoiceModule> = () => import("@rylow/voice"),
): Promise<VoiceLoadResult> {
  cached ??= importer().then(
    (voice): VoiceLoadResult => ({ ok: true, voice }),
    (e: unknown): VoiceLoadResult => ({
      ok: false,
      reason: `Voice input could not be loaded: ${(e as Error).message.split("\n")[0]}`,
      hint: "Voice is optional. Reinstall Rylow, or run /doctor for details.",
    }),
  );
  return cached;
}

/** For tests. */
export function resetVoiceLoaderForTests(): void {
  cached = undefined;
}
