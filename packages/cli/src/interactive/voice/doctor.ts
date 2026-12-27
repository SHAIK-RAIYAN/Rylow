import { loadVoice, type VoiceLoadResult } from "../../runtime/voice-loader.js";
import { formatMb } from "./messages.js";

export interface VoiceDoctorInput {
  enabled: boolean;
  engine: "local" | "deepgram";
  profile: "light" | "standard" | "quality";
  /** Test seam. */
  load?: (() => Promise<VoiceLoadResult>) | undefined;
}

/**
 * The Voice line of `rylow doctor`: ready, not set up, or the one piece that is missing. Looks at
 * the runtime, the models and the recorders; it never opens the microphone or the network.
 */
export async function voiceDoctorLine(
  input: VoiceDoctorInput,
): Promise<{ level: "ok" | "warn"; text: string }> {
  const loaded = await (input.load ?? loadVoice)();
  if (!loaded.ok) return { level: "warn", text: `not available. ${loaded.reason}` };
  const st = await loaded.voice.voiceStatusAsync({ profile: input.profile });
  const off = input.enabled ? "" : " (off)";

  if (st.ssh)
    return { level: "ok", text: "no microphone over SSH. Use Rylow where the microphone is" };
  if (input.engine === "local" && st.ready) {
    return {
      level: "ok",
      text: input.enabled ? "ready. Hold Space to talk" : "ready, off. Turn it on with /voice",
    };
  }
  const missing: string[] = [];
  if (input.engine === "local") {
    if (!st.runtime.sherpa) missing.push("speech runtime");
    if (!st.models.allInstalled) missing.push(`voice model (${formatMb(st.models.missingBytes)})`);
  }
  if (!st.recorder.found) missing.push("audio recorder");
  if (input.engine === "deepgram") {
    return {
      level: input.enabled ? "warn" : "ok",
      text: st.recorder.found
        ? `Deepgram engine, ready if a key is set${off}`
        : "Deepgram engine, but no audio recorder is installed",
    };
  }
  if (missing.length === 3 || (!st.runtime.sherpa && !st.models.allInstalled)) {
    return { level: input.enabled ? "warn" : "ok", text: "not set up. Run /voice setup in Rylow" };
  }
  return {
    level: input.enabled ? "warn" : "ok",
    text: `missing ${missing.join(" and ")}. Run /voice setup in Rylow`,
  };
}
