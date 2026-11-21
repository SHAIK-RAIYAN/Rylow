import * as fs from "node:fs/promises";
import * as path from "node:path";
import { applyEol } from "./diff-util.js";

export interface AtomicWriteOptions {
  eol?: "\r\n" | "\n" | undefined;
  bom?: boolean | undefined;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Atomically writes data to a target path via a temporary file, fsync, and rename.
 * Automatically retries up to 3 times on Windows EPERM / EBUSY (antivirus or index locks).
 */
export async function atomicWriteFile(
  targetPath: string,
  content: string,
  options?: AtomicWriteOptions,
): Promise<{ bytes: number }> {
  const dir = path.dirname(targetPath);
  await fs.mkdir(dir, { recursive: true });

  const formattedContent = options?.eol ? applyEol(content, options.eol) : content;

  let outBuf: Buffer;
  if (options?.bom) {
    const bomBuf = Buffer.from([0xef, 0xbb, 0xbf]);
    const contentBuf = Buffer.from(formattedContent, "utf8");
    outBuf = Buffer.concat([bomBuf, contentBuf]);
  } else {
    outBuf = Buffer.from(formattedContent, "utf8");
  }

  const randSuffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const tempPath = path.join(dir, `.${path.basename(targetPath)}.${randSuffix}.tmp`);

  const fileHandle = await fs.open(tempPath, "w");
  try {
    await fileHandle.write(outBuf);
    await fileHandle.sync(); // fsync
  } finally {
    await fileHandle.close();
  }

  // Rename temp file over targetPath with retry on Windows
  let attempts = 0;
  const maxAttempts = 3;
  while (attempts < maxAttempts) {
    try {
      await fs.rename(tempPath, targetPath);
      break;
    } catch (err: unknown) {
      attempts += 1;
      const code = (err as { code?: string }).code;
      if (attempts < maxAttempts && (code === "EPERM" || code === "EBUSY" || code === "EACCES")) {
        await sleep(100);
        continue;
      }
      // If rename failed and we exhausted retries, clean up temp file
      try {
        await fs.rm(tempPath, { force: true });
      } catch {
        // ignore cleanup error
      }
      throw err;
    }
  }

  return { bytes: outBuf.length };
}
