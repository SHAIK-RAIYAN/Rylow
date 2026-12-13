import type { ChildProcess, SpawnOptions } from "node:child_process";
import crossSpawn from "cross-spawn";
import { LspClient } from "./client.js";
import type { LspServerConfig } from "./types.js";

export type SpawnFn = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
) => ChildProcess;

export interface SpawnClientOptions {
  /** Override for tests; defaults to cross-spawn (handles Windows .cmd shims). */
  spawn?: SpawnFn | undefined;
  requestTimeoutMs?: number | undefined;
  /** Called when the language server executable does not exist. */
  onNotInstalled?: ((serverName: string, command: string) => void) | undefined;
}

/**
 * Builds a spawnClientFn for LspManager that starts the configured language
 * server over stdio. Returns null (and reports "not installed") on ENOENT, so a
 * missing server degrades to a clear message instead of an error.
 */
export function createSpawnClientFn(options: SpawnClientOptions = {}) {
  const spawnFn: SpawnFn = options.spawn ?? ((c, a, o) => crossSpawn(c, a, o));
  return async (
    serverName: string,
    config: LspServerConfig,
    workspaceRoot: string,
  ): Promise<LspClient | null> => {
    const [command, ...args] = config.command;
    if (!command) return null;

    const child = spawnFn(command, args, {
      cwd: workspaceRoot,
      stdio: "pipe",
      windowsHide: true,
    });

    const started = await new Promise<{ ok: true } | { ok: false; error: NodeJS.ErrnoException }>(
      (resolve) => {
        child.once("error", (error: NodeJS.ErrnoException) => resolve({ ok: false, error }));
        child.once("spawn", () => resolve({ ok: true }));
        // Some spawn shims never emit "spawn"; a live pid counts as started.
        if (child.pid !== undefined) setImmediate(() => resolve({ ok: true }));
      },
    );
    if (!started.ok) {
      if (started.error.code === "ENOENT") {
        options.onNotInstalled?.(serverName, command);
        return null;
      }
      throw started.error;
    }
    if (!child.stdout || !child.stdin) {
      child.kill();
      throw new Error(`language server '${command}' started without stdio pipes`);
    }
    // Keep a late crash from becoming an unhandled 'error' event.
    child.on("error", () => {});
    child.stderr?.resume();

    return new LspClient(child.stdout, child.stdin, {
      workspaceRoot,
      name: serverName,
      requestTimeoutMs: options.requestTimeoutMs,
      onShutdown: () => {
        if (!child.killed && child.exitCode === null) child.kill();
      },
    });
  };
}
