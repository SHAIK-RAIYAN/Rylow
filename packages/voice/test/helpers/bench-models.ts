import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * The real-model tests run only when RYLOW_VOICE_BENCH_DIR points at the benchmark's
 * `voice-bench` folder (it holds `downloads/` and `audio/`). Models are linked, never
 * copied: a temp models root gets one junction per model id. A marker file is added to
 * each linked folder so the installer treats it as installed.
 */
const LAYOUT: Record<string, string> = {
  "silero-vad": "silero",
  "stream-zipformer-en": "x-zip/sherpa-onnx-streaming-zipformer-en-2023-06-26",
  "punct-en": "x-punct/sherpa-onnx-online-punct-en-2024-08-06",
  "moonshine-base-en": "x-moonbase/sherpa-onnx-moonshine-base-en-quantized-2026-02-27",
  "moonshine-tiny-en": "x-moontiny/sherpa-onnx-moonshine-tiny-en-quantized-2026-02-27",
  "parakeet-tdt-v2-int8": "x-parakeet/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8",
};

export function benchDir(): string | undefined {
  const d = process.env.RYLOW_VOICE_BENCH_DIR;
  return d && fs.existsSync(path.join(d, "downloads")) ? d : undefined;
}

export async function linkBenchModels(
  sha: (id: string) => string,
): Promise<{ root: string; audio: string } | undefined> {
  const bench = benchDir();
  if (!bench) return undefined;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-voice-models-"));
  for (const [id, rel] of Object.entries(LAYOUT)) {
    const target = path.join(bench, "downloads", rel);
    if (!fs.existsSync(target)) continue;
    const marker = path.join(target, ".rylow-model.json");
    if (!fs.existsSync(marker)) fs.writeFileSync(marker, JSON.stringify({ id, sha256: sha(id) }));
    fs.symlinkSync(target, path.join(root, id), "junction");
  }
  return { root, audio: path.join(bench, "audio") };
}
