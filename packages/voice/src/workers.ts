import fs from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Locates a worker script. In the bundled CLI the workers sit next to the chunk that
 * imports this file (`dist/voice-engine-worker.mjs`); from source they are the `.ts`
 * files beside it.
 */
export function workerFile(distName: string, srcRelative: string): string {
  const bundled = fileURLToPath(new URL(`./${distName}.mjs`, import.meta.url));
  if (fs.existsSync(bundled)) return bundled;
  return fileURLToPath(new URL(srcRelative, import.meta.url));
}

export const engineWorkerFile = () => workerFile("voice-engine-worker", "./engine/worker.ts");
export const captureWorkerFile = () => workerFile("voice-capture-worker", "./capture/pv-worker.ts");

/** Node flags a worker needs: type stripping when it runs from `.ts` source. */
export function workerNodeArgs(file: string): string[] {
  const args = ["--disable-warning=ExperimentalWarning"];
  if (file.endsWith(".ts")) args.push("--experimental-strip-types");
  return args;
}
