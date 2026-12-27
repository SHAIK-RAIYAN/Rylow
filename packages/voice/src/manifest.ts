import type { VoiceProfile } from "./types.js";

const B = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models";

export type ModelRole = "vad" | "stream-asr" | "punct" | "final-asr";

export interface ModelEntry {
  id: string;
  label: string;
  role: ModelRole;
  kind: "archive" | "file";
  url: string;
  sizeBytes: number;
  sha256: string;
  license: string;
  licenseNote: string;
  /** Files kept from the archive (names relative to its single top folder). */
  keep: string[];
  /** false: recorded but never offered or downloaded (see licenseNote). */
  enabled: boolean;
  /** Approximate resident memory with the model loaded (research/voice-benchmark.md). */
  ramMb: number;
}

/**
 * Every downloadable model in one place. Sizes and SHA-256 are of the files as
 * downloaded on 2026-12-27 and match the sherpa-onnx release checksum.txt.
 * URLs were checked to resolve (HTTP 200 with Accept-Ranges: bytes) the same day.
 */
export const MODELS: readonly ModelEntry[] = [
  {
    id: "silero-vad",
    label: "Silero VAD",
    role: "vad",
    kind: "file",
    url: `${B}/silero_vad.onnx`,
    sizeBytes: 643_854,
    sha256: "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6",
    license: "MIT",
    licenseNote: "LICENSE on snakers4/silero-vad master",
    keep: ["silero_vad.onnx"],
    enabled: true,
    ramMb: 110,
  },
  {
    id: "stream-zipformer-en",
    label: "Streaming zipformer en (live text)",
    role: "stream-asr",
    kind: "archive",
    url: `${B}/sherpa-onnx-streaming-zipformer-en-2023-06-26.tar.bz2`,
    sizeBytes: 310_414_022,
    sha256: "639e25b578e9e997131402199419c13a941f8e4e198e2da1ce57dbf5cf401282",
    license: "Apache-2.0",
    licenseNote: "HF metadata of csukuangfj/sherpa-onnx-streaming-zipformer-en-2023-06-26",
    keep: [
      "encoder-epoch-99-avg-1-chunk-16-left-128.int8.onnx",
      "decoder-epoch-99-avg-1-chunk-16-left-128.int8.onnx",
      "joiner-epoch-99-avg-1-chunk-16-left-128.int8.onnx",
      "tokens.txt",
      "bpe.model",
    ],
    enabled: true,
    ramMb: 240,
  },
  {
    id: "punct-en",
    label: "Online punctuation en",
    role: "punct",
    kind: "archive",
    url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/punctuation-models/sherpa-onnx-online-punct-en-2024-08-06.tar.bz2",
    sizeBytes: 30_667_839,
    sha256: "9f5e5a72c7d2829635bd074fce92b6bbd5b78da8a52e7ad8ed1be933f366b99d",
    license: "Apache-2.0",
    licenseNote: "origin repo frankyoujian/Edge-Punct-Casing (HF metadata and GitHub licence)",
    keep: ["model.int8.onnx", "bpe.vocab"],
    enabled: true,
    ramMb: 30,
  },
  {
    id: "moonshine-base-en",
    label: "Moonshine base en (final text)",
    role: "final-asr",
    kind: "archive",
    url: `${B}/sherpa-onnx-moonshine-base-en-quantized-2026-02-27.tar.bz2`,
    sizeBytes: 111_266_225,
    sha256: "43232c1d13013d37317163baec3135bd771a186a4356f28c889bab453bb0e891",
    license: "MIT",
    licenseNote: "LICENSE inside the archive; HF UsefulSensors/moonshine-base is mit",
    keep: ["encoder_model.ort", "decoder_model_merged.ort", "tokens.txt", "LICENSE"],
    enabled: true,
    ramMb: 470,
  },
  {
    id: "moonshine-tiny-en",
    label: "Moonshine tiny en (light final text)",
    role: "final-asr",
    kind: "archive",
    url: `${B}/sherpa-onnx-moonshine-tiny-en-quantized-2026-02-27.tar.bz2`,
    sizeBytes: 29_858_559,
    sha256: "9ec31b342d8fa3240c3b81b8f82e1cf7e3ac467c93ca5a999b741d5887164f8d",
    license: "MIT",
    licenseNote: "LICENSE inside the archive; HF UsefulSensors/moonshine-tiny is mit",
    keep: ["encoder_model.ort", "decoder_model_merged.ort", "tokens.txt", "LICENSE"],
    enabled: true,
    ramMb: 320,
  },
  {
    id: "parakeet-tdt-v2-int8",
    label: "Parakeet TDT 0.6B v2 int8 (best quality)",
    role: "final-asr",
    kind: "archive",
    url: `${B}/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8.tar.bz2`,
    sizeBytes: 482_423_982,
    sha256: "32138e576b4f074155bb3c51f3a7c242c741948b5fce2c6e670cfbf43ccd4775",
    license: "CC-BY-4.0",
    licenseNote: "huggingface.co/nvidia/parakeet-tdt-0.6b-v2; attribution required (see README)",
    keep: [
      "encoder.int8.onnx",
      "encoder.int8.weights",
      "decoder.int8.onnx",
      "joiner.int8.onnx",
      "tokens.txt",
    ],
    enabled: true,
    ramMb: 1140,
  },
  {
    id: "kroko-en",
    label: "Kroko EN community streaming",
    role: "stream-asr",
    kind: "archive",
    url: `${B}/sherpa-onnx-streaming-zipformer-en-kroko-2025-08-06.tar.bz2`,
    sizeBytes: 57_267_600,
    sha256: "c8676e5ff9ac2a85296e53ee0fd4d5fb1db6770e7a7647166eeafe349ade6834",
    license: "unclear (README: CC-BY-SA community models; HF metadata: other)",
    licenseNote:
      "Disabled until Banafo confirms the license in writing (owner decision 2026-12-27)",
    keep: [],
    enabled: false,
    ramMb: 257,
  },
];

export interface ProfileSpec {
  id: VoiceProfile;
  label: string;
  /** Model ids needed, in download order. */
  models: string[];
  /** The offline model that decodes the whole clip on stop. */
  finalModel: string;
}

export const PROFILES: Record<VoiceProfile, ProfileSpec> = {
  light: {
    id: "light",
    label: "Light (live text, small, fast final)",
    models: ["silero-vad", "stream-zipformer-en", "punct-en", "moonshine-tiny-en"],
    finalModel: "moonshine-tiny-en",
  },
  standard: {
    id: "standard",
    label: "Standard (live text, Moonshine base final)",
    models: ["silero-vad", "stream-zipformer-en", "punct-en", "moonshine-base-en"],
    finalModel: "moonshine-base-en",
  },
  quality: {
    id: "quality",
    label: "Best quality (live text, Parakeet final)",
    models: ["silero-vad", "stream-zipformer-en", "punct-en", "parakeet-tdt-v2-int8"],
    finalModel: "parakeet-tdt-v2-int8",
  },
};

export function getModel(id: string, models: readonly ModelEntry[] = MODELS): ModelEntry {
  const m = models.find((x) => x.id === id);
  if (!m) throw new Error(`unknown voice model: ${id}`);
  return m;
}

export function profileModels(
  profile: VoiceProfile,
  models: readonly ModelEntry[] = MODELS,
): ModelEntry[] {
  return PROFILES[profile].models.map((id) => getModel(id, models));
}
