import { spawn } from "node:child_process";

export interface GitExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

/**
 * Runs the system `git` binary using argument arrays and isolated execution flags.
 * Disables hooks and fsmonitor by default for read operations to avoid unintended side effects.
 */
export async function execGit(
  args: string[],
  cwd: string,
  options?: { timeoutMs?: number; signal?: AbortSignal },
): Promise<GitExecResult> {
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

    let stdout = "";
    let stderr = "";

    cp.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    cp.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    cp.on("error", (err) => {
      reject(err);
    });

    cp.on("close", (code) => {
      resolve({
        stdout,
        stderr,
        exitCode: code ?? 1,
      });
    });
  });
}
