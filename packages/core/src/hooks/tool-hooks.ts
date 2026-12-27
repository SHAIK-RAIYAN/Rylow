import { spawn } from "node:child_process";
import { auditLog, redactSecrets } from "@rylow/sandbox";

/**
 * Opt-in tool hooks. Commands come from the USER's settings only (`hooks.preToolUse`,
 * `hooks.postToolUse`; project and local settings cannot set them) and never run in an
 * untrusted workspace. Each command gets a JSON payload on stdin. Exit code 2 from a
 * preToolUse hook blocks the call and its stderr (else stdout) is the message shown to the
 * model. Any other failure or a timeout is logged and does not block.
 */

export interface HookSettings {
  preToolUse?: readonly string[] | undefined;
  postToolUse?: readonly string[] | undefined;
  timeoutMs?: number | undefined;
}

export interface PreToolPayload {
  tool: string;
  args: unknown;
  risk?: string | undefined;
  sessionId?: string | undefined;
}

export interface PostToolPayload extends PreToolPayload {
  ok: boolean;
  /** Result text, cut to 2000 chars and redacted. */
  content?: string | undefined;
}

export interface ToolHooks {
  /** Resolves to a block message when a hook exits with code 2. */
  preToolUse(payload: PreToolPayload): Promise<{ blocked: true; message: string } | undefined>;
  postToolUse(payload: PostToolPayload): Promise<void>;
}

export interface HookRunResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export type HookExec = (
  command: string,
  stdin: string,
  options: { cwd: string; timeoutMs: number },
) => Promise<HookRunResult>;

const MAX_CAPTURE = 8_000;

export const spawnHook: HookExec = (command, stdin, { cwd, timeoutMs }) =>
  new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, {
        shell: true,
        cwd,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (err) {
      resolve({ exitCode: null, stdout: "", stderr: String(err), timedOut: false });
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
      // Grandchildren of the shell can keep the pipes open, so "close" may never come.
      resolve({ exitCode: null, stdout, stderr, timedOut });
    }, timeoutMs);
    child.stdout?.on("data", (d: Buffer) => {
      if (stdout.length < MAX_CAPTURE) stdout += d.toString();
    });
    child.stderr?.on("data", (d: Buffer) => {
      if (stderr.length < MAX_CAPTURE) stderr += d.toString();
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ exitCode: null, stdout, stderr: stderr || String(err), timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code, stdout, stderr, timedOut });
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(stdin);
  });

export function createToolHooks(options: {
  settings: HookSettings | undefined;
  workspaceRoot: string;
  /** Read per call; hooks never run while this is false. */
  isTrusted: () => boolean;
  exec?: HookExec | undefined;
}): ToolHooks | undefined {
  const pre = options.settings?.preToolUse ?? [];
  const post = options.settings?.postToolUse ?? [];
  if (pre.length === 0 && post.length === 0) return undefined;
  const exec = options.exec ?? spawnHook;
  const timeoutMs = options.settings?.timeoutMs ?? 10_000;

  const run = async (
    event: "preToolUse" | "postToolUse",
    commands: readonly string[],
    payload: PreToolPayload | PostToolPayload,
  ): Promise<HookRunResult[]> => {
    if (!options.isTrusted()) return [];
    const stdin = JSON.stringify({ event, cwd: options.workspaceRoot, ...payload });
    const results: HookRunResult[] = [];
    for (const command of commands) {
      const res = await exec(command, stdin, { cwd: options.workspaceRoot, timeoutMs });
      results.push(res);
      auditLog({
        type: "hook",
        event,
        tool: payload.tool,
        exitCode: res.exitCode,
        timedOut: res.timedOut,
      });
      if (event === "preToolUse" && res.exitCode === 2) break;
    }
    return results;
  };

  return {
    async preToolUse(payload) {
      const results = await run("preToolUse", pre, payload);
      const blocker = results.find((r) => r.exitCode === 2);
      if (!blocker) return undefined;
      const text = (blocker.stderr || blocker.stdout).trim();
      return {
        blocked: true,
        message: redactSecrets(text) || `Blocked by a preToolUse hook for '${payload.tool}'`,
      };
    },
    async postToolUse(payload) {
      const content = payload.content ? redactSecrets(payload.content).slice(0, 2000) : undefined;
      await run("postToolUse", post, { ...payload, content });
    },
  };
}
