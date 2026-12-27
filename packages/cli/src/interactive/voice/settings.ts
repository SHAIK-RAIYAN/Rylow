import type { Choice, SettingOption, SettingsEnv, SettingsHost } from "../settings/registry.js";

/**
 * The Voice section of /settings. Plain labels, one line of hint each. "Live" rows take effect at
 * once (the controller re-reads the settings); the rest say so. Imported by the registry, so this
 * file only uses its types.
 */

const applyLive = (host: SettingsHost): void => host.state.voiceController?.applySettings();

const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);

/** "a, b, c" or lines to a clean list: trimmed, no empties, no duplicates, 60 characters at most. */
export function parseTerms(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of text.split(/[,\n]/)) {
    const t = part.trim().slice(0, 60);
    const key = t.toLowerCase();
    if (!t || seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  return out;
}

function termsText(v: unknown): string {
  const items = list(v);
  if (items.length === 0) return "none";
  const text = items.join(", ");
  return text.length > 40 ? `${items.length} words` : text;
}

function deviceChoices(env: SettingsEnv): Choice[] {
  const devices = env.state.voiceController?.devices ?? [];
  const items: Choice[] = [{ value: "", label: "System default" }];
  for (const d of devices) items.push({ value: d.id, label: d.name });
  return items;
}

export const VOICE_OPTIONS: SettingOption[] = [
  {
    id: "voice.enabled",
    section: "voice",
    label: "Voice input",
    hint: "Speak instead of typing. Words appear in the prompt; nothing is sent for you.",
    kind: "bool",
    key: "voice.enabled",
    live: applyLive,
    check: (host, v) => {
      const state = host.state.voiceController?.statusSummary() ?? "";
      return v === true && state.startsWith("needs")
        ? "Set it up first: run /voice setup."
        : undefined;
    },
    keywords: "speech microphone dictation talk",
  },
  {
    id: "voice.holdToTalk",
    section: "voice",
    label: "Hold to talk",
    hint: "Hold Space for 1 second to talk, let go to stop. Ctrl+Space always works.",
    kind: "bool",
    key: "voice.holdToTalk",
    live: applyLive,
    keywords: "space key push to talk",
  },
  {
    id: "voice.engine",
    section: "voice",
    label: "Engine",
    hint: "Local is free and stays on this machine. Deepgram needs your own key.",
    kind: "enum",
    key: "voice.engine",
    choices: [
      { value: "local", label: "Local (free)", hint: "Runs on this machine" },
      { value: "deepgram", label: "Deepgram", hint: "Audio goes to Deepgram with your key" },
    ],
    warn: "Deepgram sends what you say to Deepgram. Local never leaves this machine.",
    check: (host, v) =>
      v === "deepgram" && host.state.voiceController?.deepgramKey !== true
        ? "Add a Deepgram key first (Voice, Deepgram key)."
        : undefined,
    live: applyLive,
    keywords: "cloud local whisper stt",
  },
  {
    id: "voice.profile",
    section: "voice",
    label: "Quality",
    hint: "Light is small and quick. Best is the most exact and needs a bigger download.",
    kind: "enum",
    key: "voice.profile",
    choices: [
      { value: "light", label: "Light", hint: "Small final model, fastest" },
      { value: "standard", label: "Standard", hint: "Balanced" },
      { value: "quality", label: "Best", hint: "Most exact, about 370 MB more to download" },
    ],
    live: applyLive,
    keywords: "model accuracy size moonshine parakeet",
  },
  {
    id: "voice.language",
    section: "voice",
    label: "Language",
    hint: "English only. The accent setting changes Deepgram results; local ignores it.",
    kind: "enum",
    key: "voice.language",
    choices: [
      { value: "en", label: "English (auto)" },
      { value: "en-IN", label: "English (India)", hint: "Deepgram only" },
      { value: "en-GB", label: "English (UK)", hint: "Deepgram only" },
      { value: "en-US", label: "English (US)", hint: "Deepgram only" },
    ],
    live: applyLive,
    keywords: "accent india uk us",
  },
  {
    id: "voice.device",
    section: "voice",
    label: "Microphone",
    hint: "Which microphone to use. The list comes from this machine.",
    kind: "enum",
    key: "voice.device",
    choices: deviceChoices,
    format: (v, env) => {
      const id = typeof v === "string" ? v : "";
      if (!id) return "System default";
      return env.state.voiceController?.devices.find((d) => d.id === id)?.name ?? id;
    },
    live: applyLive,
    keywords: "mic input device",
  },
  {
    id: "voice.customTerms",
    section: "voice",
    label: "My words",
    hint: "Names and terms to listen for, separated by commas.",
    kind: "text",
    key: "voice.customTerms",
    placeholder: "Rylow, Kubernetes, my-project",
    parse: parseTerms,
    format: termsText,
    live: (host) => host.state.voiceController?.scheduleVocabulary(),
    keywords: "vocabulary dictionary terms names",
  },
  {
    id: "voice.correction",
    section: "voice",
    label: "Fix spoken code",
    hint: "Turn 'src slash config dot ts' into src/config.ts and fix developer words. Ctrl+Z undoes.",
    kind: "bool",
    key: "voice.correction",
    live: applyLive,
    keywords: "correct postprocess identifiers paths",
  },
  {
    id: "voice.deepgramKey",
    section: "voice",
    label: "Deepgram key",
    hint: "Your own key, only for the Deepgram engine. Enter to connect, replace or remove.",
    kind: "action",
    action: "voice:key",
    value: (env) => env.keyStatus.get("voice-deepgram") ?? "not set",
    resettable: false,
    keywords: "api key token cloud",
  },
  {
    id: "voice.status",
    section: "voice",
    label: "Voice status",
    hint: "Whether voice can start now, and what is missing. Enter shows details.",
    kind: "info",
    value: (env) => env.state.voiceController?.statusSummary() ?? "unavailable",
    detail: (env) => env.state.voiceController?.statusLines() ?? ["Voice is not available here."],
    resettable: false,
    keywords: "ready missing runtime",
  },
  {
    id: "voice.models",
    section: "voice",
    label: "Voice models",
    hint: "Download or remove the speech models. Enter to choose.",
    kind: "action",
    action: "voice:models",
    value: (env) => env.state.voiceController?.modelsSummary() ?? "",
    resettable: false,
    keywords: "download remove delete size disk",
  },
];

/** Which voice rows apply at once and which wait; shown in the guide. */
export const VOICE_LIVE: Record<string, boolean> = {
  "voice.enabled": true,
  "voice.holdToTalk": true,
  "voice.engine": true,
  "voice.profile": true,
  "voice.language": true,
  "voice.device": true,
  "voice.customTerms": true,
  "voice.correction": true,
};
