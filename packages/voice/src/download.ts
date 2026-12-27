import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { type ModelEntry, profileModels } from "./manifest.js";
import { modelsDir } from "./paths.js";
import { type DownloadProgress, VoiceError, type VoiceProfile } from "./types.js";

const MARKER = ".rylow-model.json";

export interface EnsureModelsOptions {
  /** Cache root. Default: the OS cache dir (see modelsDir). */
  dir?: string;
  signal?: AbortSignal;
  /** Test seam: replace the model table. */
  manifest?: readonly ModelEntry[];
  /** Test seam: fetch implementation. */
  fetch?: typeof fetch;
  /** Retries per model after a network error (each resumes with Range). Default 3. */
  retries?: number;
  /** Delay before a retry, ms. Default 500 times the attempt number. */
  retryDelayMs?: number;
}

export interface EnsureModelsResult {
  dir: string;
  /** model id to the directory holding its files. */
  dirs: Record<string, string>;
}

export interface InstalledModel {
  id: string;
  installed: boolean;
  dir: string;
}

export function modelDir(root: string, id: string): string {
  return path.join(root, id);
}

export function isInstalled(root: string, entry: ModelEntry): boolean {
  try {
    const marker = JSON.parse(fs.readFileSync(path.join(modelDir(root, entry.id), MARKER), "utf8"));
    if (marker.sha256 !== entry.sha256) return false;
    return entry.keep.every((f) => fs.existsSync(path.join(modelDir(root, entry.id), f)));
  } catch {
    return false;
  }
}

/** Which models of a profile are on disk. Sync and cheap (no hashing). */
export function installedModels(
  profile: VoiceProfile,
  opts: { dir?: string; manifest?: readonly ModelEntry[] } = {},
): InstalledModel[] {
  const root = opts.dir ?? modelsDir();
  return profileModels(profile, opts.manifest).map((m) => ({
    id: m.id,
    installed: isInstalled(root, m),
    dir: modelDir(root, m.id),
  }));
}

function abortError(): Error {
  const e = new Error("download cancelled");
  e.name = "AbortError";
  return e;
}

function fail(model: ModelEntry, detail: string): VoiceError {
  return new VoiceError(
    "MODEL_DOWNLOAD_FAILED",
    `Could not download ${model.label}: ${detail}`,
    "Check the network connection and run the download again; it resumes where it stopped.",
  );
}

export async function sha256File(file: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 1 << 20 })) {
    if (signal?.aborted) throw abortError();
    hash.update(chunk as Buffer);
  }
  return hash.digest("hex");
}

/**
 * Downloads, verifies and installs every model a profile needs.
 * Resumes with HTTP Range, checks SHA-256, extracts to a temp dir and renames it
 * into place, so a half-installed model never looks installed. Cancel with `signal`
 * (rejects with an AbortError; the partial file stays for the next run to resume).
 */
export async function ensureModels(
  profile: VoiceProfile,
  onProgress?: (p: DownloadProgress) => void,
  opts: EnsureModelsOptions = {},
): Promise<EnsureModelsResult> {
  const root = opts.dir ?? modelsDir();
  const models = profileModels(profile, opts.manifest);
  return ensureModelList(models, root, onProgress, opts);
}

export async function ensureModelList(
  models: ModelEntry[],
  root: string,
  onProgress: ((p: DownloadProgress) => void) | undefined,
  opts: EnsureModelsOptions = {},
): Promise<EnsureModelsResult> {
  for (const m of models) {
    if (!m.enabled) throw fail(m, "this model is disabled");
  }
  await fsp.mkdir(root, { recursive: true });
  const todo = models.filter((m) => !isInstalled(root, m));
  const overallTotal = todo.reduce((a, m) => a + m.sizeBytes, 0);
  let overallDone = 0;
  const dirs: Record<string, string> = {};
  const t0 = Date.now();

  for (const m of models) {
    dirs[m.id] = modelDir(root, m.id);
    if (!todo.includes(m)) {
      onProgress?.({
        modelId: m.id,
        label: m.label,
        phase: "skip",
        receivedBytes: m.sizeBytes,
        totalBytes: m.sizeBytes,
        overallReceivedBytes: overallDone,
        overallTotalBytes: overallTotal,
        bytesPerSec: 0,
      });
      continue;
    }
    const base = overallDone;
    const emit = (phase: DownloadProgress["phase"], received: number) => {
      const secs = Math.max((Date.now() - t0) / 1000, 0.001);
      onProgress?.({
        modelId: m.id,
        label: m.label,
        phase,
        receivedBytes: received,
        totalBytes: m.sizeBytes,
        overallReceivedBytes: base + received,
        overallTotalBytes: overallTotal,
        bytesPerSec: Math.round((base + received) / secs),
      });
    };
    await installOne(m, root, emit, opts);
    overallDone += m.sizeBytes;
  }
  return { dir: root, dirs };
}

type Emit = (phase: DownloadProgress["phase"], received: number) => void;

async function installOne(m: ModelEntry, root: string, emit: Emit, opts: EnsureModelsOptions) {
  const partDir = path.join(root, ".partial");
  await fsp.mkdir(partDir, { recursive: true });
  const ext = /\.(tar\.\w+|tgz)$/.exec(m.url)?.[0] ?? ".tar";
  const archiveName = m.kind === "archive" ? `${m.id}${ext}` : m.keep[0];
  const partFile = path.join(partDir, `${archiveName ?? m.id}.part`);

  const maxRetries = opts.retries ?? 3;
  let attempt = 0;
  for (;;) {
    try {
      await downloadResumable(m, partFile, emit, opts);
      break;
    } catch (e) {
      if ((e as Error).name === "AbortError") throw e;
      if (e instanceof VoiceError && !(e as { retryable?: boolean }).retryable) throw e;
      attempt++;
      if (attempt > maxRetries) {
        throw e instanceof VoiceError ? e : fail(m, (e as Error).message);
      }
      await sleep((opts.retryDelayMs ?? 500) * attempt, opts.signal);
    }
  }

  emit("verify", m.sizeBytes);
  const sum = await sha256File(partFile, opts.signal);
  if (sum !== m.sha256) {
    await fsp.rm(partFile, { force: true });
    throw fail(m, "SHA-256 mismatch (the file was removed; try again)");
  }

  const stage = path.join(root, `.stage-${m.id}-${process.pid}`);
  await fsp.rm(stage, { recursive: true, force: true });
  await fsp.mkdir(stage, { recursive: true });
  try {
    if (m.kind === "archive") {
      emit("extract", m.sizeBytes);
      await extractArchive(partFile, path.join(stage, "x"), opts.signal);
      const xdir = path.join(stage, "x");
      const tops = await fsp.readdir(xdir);
      const top = tops.length === 1 && tops[0] ? path.join(xdir, tops[0]) : xdir;
      const out = path.join(stage, "out");
      await fsp.mkdir(out);
      for (const name of m.keep) {
        const from = path.join(top, name);
        if (!fs.existsSync(from)) throw fail(m, `archive is missing ${name}`);
        await fsp.rename(from, path.join(out, name));
      }
      await finish(out);
    } else {
      const out = path.join(stage, "out");
      await fsp.mkdir(out);
      await fsp.copyFile(partFile, path.join(out, m.keep[0] ?? m.id));
      await finish(out);
    }
  } finally {
    await fsp.rm(stage, { recursive: true, force: true });
  }
  await fsp.rm(partFile, { force: true });
  emit("done", m.sizeBytes);

  async function finish(out: string) {
    await fsp.writeFile(
      path.join(out, MARKER),
      JSON.stringify({ id: m.id, sha256: m.sha256, license: m.license, installed: Date.now() }),
    );
    const final = modelDir(root, m.id);
    await fsp.rm(final, { recursive: true, force: true });
    await fsp.rename(out, final);
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const onAbort = () => {
      clearTimeout(t);
      reject(abortError());
    };
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function downloadResumable(
  m: ModelEntry,
  partFile: string,
  emit: Emit,
  opts: EnsureModelsOptions,
) {
  const doFetch = opts.fetch ?? fetch;
  let have = 0;
  try {
    have = (await fsp.stat(partFile)).size;
  } catch {
    have = 0;
  }
  if (have > m.sizeBytes) {
    await fsp.rm(partFile, { force: true });
    have = 0;
  }
  if (have === m.sizeBytes) {
    emit("download", have);
    return;
  }
  if (opts.signal?.aborted) throw abortError();

  const headers: Record<string, string> = {};
  if (have > 0) headers.Range = `bytes=${have}-`;
  let res: Response;
  try {
    res = await doFetch(m.url, {
      headers,
      redirect: "follow",
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw retryable(fail(m, (e as Error).message));
  }

  if (res.status === 416) {
    // Local file is not a prefix of the remote one: start over.
    await fsp.rm(partFile, { force: true });
    throw retryable(fail(m, "partial file was stale, restarting"));
  }
  if (res.status >= 500 || res.status === 429) {
    throw retryable(fail(m, `server answered ${res.status}`));
  }
  if (res.status !== 200 && res.status !== 206) throw fail(m, `server answered ${res.status}`);
  if (!res.body) throw retryable(fail(m, "empty response"));

  let append = res.status === 206;
  if (append) {
    const cr = res.headers.get("content-range") ?? "";
    const start = /bytes (\d+)-/.exec(cr)?.[1];
    if (start === undefined || Number(start) !== have) append = false;
  }
  if (!append) have = 0; // server ignored Range: it sends the whole file
  const out = fs.createWriteStream(partFile, { flags: append ? "a" : "w" });
  // A write failure (disk full) must reject the download, not crash the app or hang on drain.
  let writeError: Error | undefined;
  out.on("error", (e) => {
    writeError = e;
  });
  let received = have;
  let lastEmit = 0;
  try {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (opts.signal?.aborted) {
        await reader.cancel().catch(() => {});
        throw abortError();
      }
      if (writeError) throw writeError;
      if (!out.write(value)) {
        await new Promise<void>((r) => {
          out.once("drain", r);
          out.once("error", r);
        });
        if (writeError) throw writeError;
      }
      received += value.byteLength;
      const now = Date.now();
      if (now - lastEmit > 100) {
        lastEmit = now;
        emit("download", Math.min(received, m.sizeBytes));
      }
    }
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw retryable(fail(m, (e as Error).message));
  } finally {
    if (!out.destroyed) await new Promise<void>((r) => out.end(() => r()));
  }
  emit("download", Math.min(received, m.sizeBytes));
  if (received < m.sizeBytes) throw retryable(fail(m, "connection closed early"));
}

function retryable(e: VoiceError): VoiceError {
  (e as { retryable?: boolean }).retryable = true;
  return e;
}

/**
 * Extracts with the system tar (bsdtar on Windows 10+ and macOS, GNU tar on Linux;
 * all read .tar.bz2 and .tar.gz). Runs with cwd set so no drive-letter path reaches tar.
 */
export async function extractArchive(archive: string, destDir: string, signal?: AbortSignal) {
  await fsp.mkdir(destDir, { recursive: true });
  const cwd = path.dirname(archive);
  const tar =
    process.platform === "win32"
      ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
      : "tar";
  const args = ["-xf", path.basename(archive), "-C", path.relative(cwd, destDir) || "."];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(tar, args, { cwd, stdio: ["ignore", "ignore", "pipe"], signal });
    let err = "";
    child.stderr.on("data", (d) => {
      err += String(d);
    });
    child.on("error", (e) => {
      if ((e as Error).name === "AbortError") reject(abortError());
      else
        reject(
          new VoiceError(
            "MODEL_DOWNLOAD_FAILED",
            `Could not start tar to unpack the model: ${e.message}`,
            "Install tar (bsdtar) with bzip2 support and retry.",
          ),
        );
    });
    child.on("close", (code) => {
      if (code === 0) resolve();
      else
        reject(
          new VoiceError(
            "MODEL_DOWNLOAD_FAILED",
            `tar failed (${code}): ${err.trim().slice(0, 200)}`,
            "Make sure tar can read .tar.bz2 archives (install bzip2), then retry.",
          ),
        );
    });
  });
}
