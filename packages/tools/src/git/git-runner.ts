import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";

export interface GitExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  /** True when stdout hit the byte budget and the process was stopped early. */
  truncated?: boolean;
}

/** Default stdout/stderr budget per git call (bytes). */
export const GIT_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

/**
 * Returns an error message when `rev` is unsafe to pass to git as a revision, or
 * undefined when it is fine. A leading dash would be parsed as an option, for
 * example `--output=<file>`, which makes git write to an arbitrary file.
 */
export function unsafeRevision(rev: string, label = "ref"): string | undefined {
  if (rev.length === 0) return `Empty ${label}.`;
  if (rev.startsWith("-")) return `Invalid ${label} '${rev}': must not start with '-'.`;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are the point
  if (/[\u0000-\u001f\u007f]/.test(rev)) return `Invalid ${label}: control characters.`;
  return undefined;
}

/**
 * Runs the system `git` binary using argument arrays and isolated execution flags.
 * Disables hooks and fsmonitor by default for read operations to avoid unintended side effects.
 * Output is decoded as a stream (multi-byte safe) and capped at `maxBytes` per stream.
 */
export async function execGit(
  args: string[],
  cwd: string,
  options?: { timeoutMs?: number; signal?: AbortSignal; maxBytes?: number },
): Promise<GitExecResult> {
  const maxBytes = options?.maxBytes ?? GIT_MAX_OUTPUT_BYTES;
  // --no-optional-locks: read commands (status, diff) skip the index refresh lock, so
  // concurrent git calls never wait on each other or on the user's own git.
  const fullArgs = [
    "--no-optional-locks",
    "-C",
    cwd,
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.hooksPath=",
    "-c",
    "core.pager=cat",
    "-c",
    "core.quotePath=false",
    ...args,
  ];

  return new Promise((resolve, reject) => {
    const cp = spawn("git", fullArgs, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      signal: options?.signal,
      timeout: options?.timeoutMs ?? 15000,
      windowsHide: true,
    });

    const outDecoder = new StringDecoder("utf8");
    const errDecoder = new StringDecoder("utf8");
    let stdout = "";
    let stderr = "";
    let outBytes = 0;
    let errBytes = 0;
    let truncated = false;

    cp.stdout.on("data", (chunk: Buffer) => {
      if (truncated) return;
      const room = maxBytes - outBytes;
      if (chunk.length > room) {
        stdout += outDecoder.write(chunk.subarray(0, Math.max(0, room)));
        outBytes = maxBytes;
        truncated = true;
        cp.kill();
        return;
      }
      outBytes += chunk.length;
      stdout += outDecoder.write(chunk);
    });
    cp.stderr.on("data", (chunk: Buffer) => {
      if (errBytes >= maxBytes) return;
      errBytes += chunk.length;
      stderr += errDecoder.write(chunk);
    });

    cp.on("error", (err) => {
      reject(err);
    });

    cp.on("close", (code) => {
      stdout += outDecoder.end();
      stderr += errDecoder.end();
      resolve({
        stdout,
        stderr,
        exitCode: truncated ? 0 : (code ?? 1),
        ...(truncated ? { truncated: true } : {}),
      });
    });
  });
}
