import * as fs from "node:fs/promises";
import * as path from "node:path";
import { applyEol } from "./diff-util.js";

export interface AtomicWriteOptions {
  eol?: "\r\n" | "\n" | undefined;
  bom?: boolean | undefined;
}

/** A fully written, fsynced temp file waiting to be renamed over its target. */
export interface PreparedWrite {
  targetPath: string;
  tempPath: string;
  bytes: number;
  /** Renames the temp file over the target (retrying transient Windows locks). */
  commit(): Promise<void>;
  /** Deletes the temp file; the target is left untouched. */
  discard(): Promise<void>;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Writes `content` to a temp file next to `targetPath` and fsyncs it, without touching the
 * target. Call `commit()` to rename it into place or `discard()` to throw it away. This lets
 * multi-file operations stage every write before any original file changes.
 */
export async function prepareAtomicWrite(
  requestedPath: string,
  content: string,
  options?: AtomicWriteOptions,
): Promise<PreparedWrite> {
  // Write through symlinks (so the link survives) and keep the file's mode (e.g. exec bit).
  const targetPath = await fs.realpath(requestedPath).catch(() => requestedPath);
  const existing = await fs.stat(targetPath).catch(() => undefined);
  const dir = path.dirname(targetPath);
  await fs.mkdir(dir, { recursive: true });

  const formattedContent = options?.eol ? applyEol(content, options.eol) : content;
  const contentBuf = Buffer.from(formattedContent, "utf8");
  const outBuf = options?.bom
    ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), contentBuf])
    : contentBuf;

  const randSuffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const tempPath = path.join(dir, `.${path.basename(targetPath)}.${randSuffix}.tmp`);
  const discard = () => fs.rm(tempPath, { force: true });

  try {
    const fileHandle = await fs.open(tempPath, "w");
    try {
      await fileHandle.write(outBuf);
      if (existing && process.platform !== "win32") await fileHandle.chmod(existing.mode & 0o7777);
      await fileHandle.sync(); // fsync
    } finally {
      await fileHandle.close();
    }
  } catch (err) {
    await discard().catch(() => undefined);
    throw err;
  }

  const commit = async () => {
    for (let attempt = 1; ; attempt++) {
      try {
        await fs.rename(tempPath, targetPath);
        return;
      } catch (err: unknown) {
        const code = (err as { code?: string }).code;
        if (attempt < 3 && (code === "EPERM" || code === "EBUSY" || code === "EACCES")) {
          await sleep(100);
          continue;
        }
        await discard().catch(() => undefined);
        throw err;
      }
    }
  };

  return { targetPath, tempPath, bytes: outBuf.length, commit, discard };
}

/**
 * Atomically writes data to a target path via a temporary file, fsync, and rename.
 * Automatically retries up to 3 times on Windows EPERM / EBUSY (antivirus or index locks).
 */
export async function atomicWriteFile(
  targetPath: string,
  content: string,
  options?: AtomicWriteOptions,
): Promise<{ bytes: number }> {
  const prepared = await prepareAtomicWrite(targetPath, content, options);
  await prepared.commit();
  return { bytes: prepared.bytes };
}
