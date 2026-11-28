import { exec, execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import * as path from "node:path";
import process from "node:process";
import { StringDecoder } from "node:string_decoder";
import { promisify } from "node:util";
import { createSandboxProvider } from "./index.js";
import { resolveInJail } from "./path-jail.js";
import { redactSecrets } from "./redact.js";
import { buildDefaultSandboxPolicy, type SandboxPolicy, type SandboxProvider } from "./types.js";

const execAsync = promisify(exec);

export interface ShellInfo {
  name: string;
  path: string;
  supportsAndAnd: boolean;
}

let cachedWinShell: string | undefined;
let cachedPosixLoginPath: string | undefined;
let posixLoginPathResolved = false;

function resolveWindowsShell(): string {
  if (cachedWinShell) return cachedWinShell;
  const pathVar = process.env.Path ?? process.env.PATH ?? "";
  for (const rawDir of pathVar.split(";")) {
    const dir = rawDir.trim().replace(/^"(.*)"$/, "$1");
    if (!dir) continue;
    const candidate = path.join(dir, "pwsh.exe");
    if (existsSync(candidate)) {
      cachedWinShell = candidate;
      return cachedWinShell;
    }
  }
  cachedWinShell = "powershell.exe";
  return cachedWinShell;
}

function resolvePosixLoginPath(shellPath: string): string | undefined {
  if (posixLoginPathResolved) return cachedPosixLoginPath;
  posixLoginPathResolved = true;
  try {
    const captured = execFileSync(shellPath, ["-lc", 'printf %s "$PATH"'], {
      timeout: 3000,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    if (captured.trim().length > 0) {
      cachedPosixLoginPath = captured;
    }
  } catch {
    // Fall back to process.env.PATH
  }
  return cachedPosixLoginPath;
}

const UNSAFE_CMD_METACHARS = /["&|<>^%\r\n]/;

/**
 * Resolves a command name on Windows across PATH directories and PATHEXT extensions.
 * Returns the original command if it already specifies an extension or no match is found.
 */
export function resolveWindowsCommand(
  file: string,
  env: Record<string, string | undefined> = process.env,
): string {
  if (!file) return file;
  const trimmed = file.trim();
  const hasSep = trimmed.includes("\\") || trimmed.includes("/");
  const ext = path.extname(trimmed);
  const pathExtRaw = env.PATHEXT ?? process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD";
  const pathExts = pathExtRaw
    .split(";")
    .map((e) => e.trim())
    .filter(Boolean);

  if (ext) {
    return trimmed;
  }

  if (hasSep) {
    for (const candidateExt of pathExts) {
      const candidate = `${trimmed}${candidateExt}`;
      if (existsSync(candidate)) return candidate;
    }
    if (existsSync(trimmed)) return trimmed;
    return trimmed;
  }

  const pathVar = env.Path ?? env.PATH ?? process.env.Path ?? process.env.PATH ?? "";
  const dirs = pathVar
    .split(";")
    .map((d) => d.trim().replace(/^"(.*)"$/, "$1"))
    .filter(Boolean);

  for (const dir of dirs) {
    for (const candidateExt of pathExts) {
      const candidate = path.join(dir, `${trimmed}${candidateExt}`);
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  }

  return trimmed;
}

/**
 * Quotes argv entries for `cmd.exe /d /s /c`, rejecting shell metacharacters.
 */
export function quoteCmdArgs(
  argv: string[],
): { ok: true; commandLine: string } | { ok: false; error: string } {
  const parts: string[] = [];
  for (const arg of argv) {
    if (UNSAFE_CMD_METACHARS.test(arg)) {
      return {
        ok: false,
        error: `INVALID_CMD_ARGUMENT: Refusing unsafe cmd metacharacter in argument '${arg}'`,
      };
    }
    if (arg.length === 0) {
      parts.push('""');
    } else if (/[\s\t]/.test(arg)) {
      parts.push(`"${arg}"`);
    } else {
      parts.push(arg);
    }
  }
  return { ok: true, commandLine: parts.join(" ") };
}

/**
 * Returns metadata about the default interactive/script shell on the current platform.
 */
export function getShellInfo(): ShellInfo {
  if (process.platform === "win32") {
    const shellPath = resolveWindowsShell();
    const name = path.basename(shellPath, ".exe").toLowerCase() === "pwsh" ? "pwsh" : "powershell";
    return {
      name,
      path: shellPath,
      supportsAndAnd: name === "pwsh",
    };
  }
  const shellPath = process.env.SHELL || "/bin/sh";
  const name = path.basename(shellPath) || "sh";
  return {
    name,
    path: shellPath,
    supportsAndAnd: true,
  };
}

export interface ProcessRunOptions {
  command: string | string[];
  cwd?: string | undefined;
  workspaceRoot: string;
  timeoutMs?: number | undefined;
  env?: Record<string, string> | undefined;
  envPassthrough?: string[] | undefined;
  maxOutputBytes?: number | undefined; // default 30KB
  sandboxed?: boolean | undefined;
  sandboxProvider?: SandboxProvider | undefined;
  sandboxPolicy?: SandboxPolicy | undefined;
  signal?: AbortSignal | undefined;
  onOutput?: ((stream: "stdout" | "stderr", text: string) => void) | undefined;
}

export interface ProcessRunResult {
  ok: boolean;
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  truncated: boolean;
  fullOutput?: string | undefined;
  durationMs: number;
  sandboxed: boolean;
  hint?: string | undefined;
  error?: string | undefined;
  code?: string | undefined;
}

const DEFAULT_ENV_ALLOWLIST = new Set([
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "WINDIR",
  "SYSTEMDRIVE",
  "COMSPEC",
  "TEMP",
  "TMP",
  "TMPDIR",
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMFILES",
  "PROGRAMFILES(X86)",
  "PROGRAMW6432",
  "PROGRAMDATA",
  "ALLUSERSPROFILE",
  "COMMONPROGRAMFILES",
  "PSMODULEPATH",
  "PROCESSOR_ARCHITECTURE",
  "NUMBER_OF_PROCESSORS",
  "USERNAME",
  "USERDOMAIN",
  "HOMEDRIVE",
  "HOMEPATH",
  "OS",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "LC_MESSAGES",
  "TERM",
  "COLORTERM",
  "TZ",
  "SSH_AUTH_SOCK",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "NODE_OPTIONS",
  "NODE_ENV",
  "CI",
  "JAVA_HOME",
  "GOPATH",
  "GOROOT",
  "CARGO_HOME",
  "RUSTUP_HOME",
  "NVM_DIR",
  "PYENV_ROOT",
  "VIRTUAL_ENV",
  "CONDA_PREFIX",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "XDG_DATA_HOME",
  "XDG_RUNTIME_DIR",
]);

const PROVIDER_KEY_ENV_VARS = new Set([
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "XAI_API_KEY",
  "DEEPSEEK_API_KEY",
  "MISTRAL_API_KEY",
  "DASHSCOPE_API_KEY",
  "MOONSHOT_API_KEY",
  "ZAI_API_KEY",
  "COHERE_API_KEY",
  "GROQ_API_KEY",
  "TOGETHER_API_KEY",
  "FIREWORKS_API_KEY",
  "CEREBRAS_API_KEY",
  "OPENROUTER_API_KEY",
  "OLLAMA_API_KEY",
  "LLAMACPP_API_KEY",
  "LMSTUDIO_API_KEY",
  "VLLM_API_KEY",
]);

const SECRET_ENV_PATTERNS = [
  /api[_-]?key/i,
  /(^|_)KEY($|_)/i,
  /(^|_)TOKEN($|_)/i,
  /secret/i,
  /password/i,
  /^aws_/i,
  /^github_token$/i,
  /^openai_/i,
  /^anthropic_/i,
  /^gemini_/i,
  /^deepseek_/i,
  /^xai_/i,
  /^grok_/i,
];

/**
 * Checks if an environment variable key is considered a secret.
 */
export function isSecretEnvVar(key: string): boolean {
  if (PROVIDER_KEY_ENV_VARS.has(key.toUpperCase())) return true;
  for (const pat of SECRET_ENV_PATTERNS) {
    if (pat.test(key)) return true;
  }
  return false;
}

/**
 * Builds safe child environment conforming to allowlist and redaction rules.
 */
export function buildChildEnvironment(
  customEnv?: Record<string, string>,
  envPassthrough?: string[],
  baseEnv: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const result: Record<string, string> = {};
  const isWin = platform === "win32";
  const passthroughExact = new Set(envPassthrough ?? []);
  const passthroughUpper = new Set((envPassthrough ?? []).map((k) => k.toUpperCase()));

  const isInPassthrough = (k: string): boolean =>
    isWin ? passthroughUpper.has(k.toUpperCase()) : passthroughExact.has(k);

  for (const [key, val] of Object.entries(baseEnv)) {
    if (val === undefined) continue;

    const inAllowlist = isWin
      ? DEFAULT_ENV_ALLOWLIST.has(key.toUpperCase())
      : DEFAULT_ENV_ALLOWLIST.has(key);
    const inPassthrough = isInPassthrough(key);
    const isAllowed = inAllowlist || inPassthrough;
    const isSecret = isSecretEnvVar(key);

    if (isAllowed) {
      if (isSecret && !inPassthrough) {
        continue; // Never pass secret variables unless explicitly in passthrough
      }
      result[key] = val;
    }
  }

  // Merge custom caller environment (excluding secrets unless allowed)
  if (customEnv) {
    for (const [k, v] of Object.entries(customEnv)) {
      if (isSecretEnvVar(k) && !isInPassthrough(k)) {
        continue;
      }
      result[k] = v;
    }
  }

  return result;
}

const ANSI_REGEX =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: standard ANSI escape sequence regex
  /[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_REGEX, "");
}

/**
 * Truncates output preserving the first 30% and last 70% of maxOutputBytes.
 */
export function truncateOutput(
  raw: string,
  maxBytes: number,
): { text: string; truncated: boolean } {
  const buf = Buffer.from(raw, "utf8");
  if (buf.length <= maxBytes) {
    return { text: raw, truncated: false };
  }

  const headBytes = Math.floor(maxBytes * 0.3);
  const tailBytes = Math.floor(maxBytes * 0.7);

  const head = buf.subarray(0, headBytes).toString("utf8");
  const tail = buf.subarray(buf.length - tailBytes).toString("utf8");

  const truncatedBytes = buf.length - (headBytes + tailBytes);
  const text = `${head}\n[... truncated ${truncatedBytes} bytes ...]\n${tail}`;
  return { text, truncated: true };
}

/**
 * Streaming bounded buffer keeping first 30% (head) and last 70% (tail) within maxBytes.
 */
class BoundedOutputBuffer {
  private readonly maxBytes: number;
  private readonly headCap: number;
  private readonly tailCap: number;
  private readonly headChunks: Buffer[] = [];
  private headLen = 0;
  private tailBuf: Buffer = Buffer.alloc(0);
  private totalBytes = 0;

  constructor(maxBytes: number) {
    this.maxBytes = Math.max(0, maxBytes);
    this.headCap = Math.floor(this.maxBytes * 0.3);
    this.tailCap = Math.max(0, this.maxBytes - this.headCap);
  }

  push(chunk: Buffer): void {
    if (chunk.length === 0) return;
    this.totalBytes += chunk.length;

    let rest = chunk;
    if (this.headLen < this.headCap) {
      const take = Math.min(this.headCap - this.headLen, rest.length);
      this.headChunks.push(Buffer.from(rest.subarray(0, take)));
      this.headLen += take;
      rest = rest.subarray(take);
    }

    if (rest.length === 0 || this.tailCap === 0) return;

    if (rest.length >= this.tailCap) {
      this.tailBuf = Buffer.from(rest.subarray(rest.length - this.tailCap));
    } else {
      const combinedLen = this.tailBuf.length + rest.length;
      if (combinedLen <= this.tailCap) {
        this.tailBuf = Buffer.concat([this.tailBuf, rest]);
      } else {
        const dropFromOld = combinedLen - this.tailCap;
        this.tailBuf = Buffer.concat([this.tailBuf.subarray(dropFromOld), rest]);
      }
    }
  }

  finalize(): { text: string; truncated: boolean } {
    const headBuf = Buffer.concat(this.headChunks, this.headLen);
    if (this.totalBytes <= this.maxBytes) {
      return {
        text: Buffer.concat([headBuf, this.tailBuf]).toString("utf8"),
        truncated: false,
      };
    }

    const droppedBytes = Math.max(0, this.totalBytes - headBuf.length - this.tailBuf.length);
    const headText = headBuf.toString("utf8");
    const tailText = this.tailBuf.toString("utf8");
    return {
      text: `${headText}\n…[${droppedBytes} bytes omitted]…\n${tailText}`,
      truncated: true,
    };
  }
}

/**
 * Kills a process and all its child processes across platforms.
 */
export async function killProcessTree(pid: number): Promise<void> {
  if (process.platform === "win32") {
    try {
      await execAsync(`taskkill /pid ${pid} /T /F`);
    } catch {
      // process might already be dead
    }
  } else {
    try {
      // Kill process group
      process.kill(-pid, "SIGTERM");
      setTimeout(() => {
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          // ignore
        }
      }, 500);
    } catch {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Executes a shell command or direct binary with output capping, timeouts, and process confinement.
 */
export async function runProcess(options: ProcessRunOptions): Promise<ProcessRunResult> {
  const start = Date.now();
  const timeoutMs = options.timeoutMs ?? 120_000;
  const maxOutputBytes = options.maxOutputBytes ?? 30 * 1024;

  // Resolve and jail cwd
  const targetCwd = options.cwd
    ? path.resolve(options.workspaceRoot, options.cwd)
    : options.workspaceRoot;

  const cwdCheck = resolveInJail(targetCwd, {
    workspaceRoot: options.workspaceRoot,
  });
  if (!cwdCheck.valid || !cwdCheck.inJail) {
    return {
      ok: false,
      exitCode: null,
      signal: null,
      timedOut: false,
      stdout: "",
      stderr: "",
      truncated: false,
      durationMs: 0,
      sandboxed: false,
      error: `CWD_OUTSIDE_WORKSPACE: '${targetCwd}' resolves outside the allowed root`,
      code: "CWD_OUTSIDE_WORKSPACE",
    };
  }

  if (options.signal?.aborted) {
    return {
      ok: false,
      exitCode: null,
      signal: null,
      timedOut: false,
      stdout: "",
      stderr: "Command aborted before start",
      truncated: false,
      durationMs: Date.now() - start,
      sandboxed: false,
      error: "ABORTED: Command aborted before start",
      code: "ABORTED",
    };
  }

  // Resolve spawn parameters
  let file: string;
  let args: string[];
  let windowsVerbatimArguments = false;

  if (Array.isArray(options.command)) {
    const rawFile = options.command[0] ?? "";
    const rawArgs = options.command.slice(1);
    if (process.platform === "win32") {
      const resolved = resolveWindowsCommand(rawFile, options.env);
      if (/\.(cmd|bat)$/i.test(resolved)) {
        const quoted = quoteCmdArgs([resolved, ...rawArgs]);
        if (!quoted.ok) {
          return {
            ok: false,
            exitCode: null,
            signal: null,
            timedOut: false,
            stdout: "",
            stderr: quoted.error,
            truncated: false,
            durationMs: Date.now() - start,
            sandboxed: false,
            error: quoted.error,
            code: "INVALID_CMD_ARGUMENT",
          };
        }
        file = process.env.ComSpec ?? process.env.COMSPEC ?? "cmd.exe";
        args = ["/d", "/s", "/c", `"${quoted.commandLine}"`];
        windowsVerbatimArguments = true;
      } else {
        file = resolved;
        args = rawArgs;
      }
    } else {
      file = rawFile;
      args = rawArgs;
    }
  } else {
    const isWindows = process.platform === "win32";
    if (isWindows) {
      file = resolveWindowsShell();
      const prefix =
        "[Console]::OutputEncoding=[Text.Encoding]::UTF8;$OutputEncoding=[Text.Encoding]::UTF8;$ErrorActionPreference='Continue';";
      const suffix = "\nif ($LASTEXITCODE) { exit $LASTEXITCODE } elseif (-not $?) { exit 1 }";
      args = [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        `${prefix}${options.command}${suffix}`,
      ];
    } else {
      file = process.env.SHELL || "/bin/sh";
      args = ["-c", options.command];
    }
  }

  let childEnv = buildChildEnvironment(options.env, options.envPassthrough);
  if (process.platform !== "win32" && !options.env?.PATH) {
    const loginPath = resolvePosixLoginPath(process.env.SHELL || "/bin/sh");
    if (loginPath) {
      childEnv.PATH = loginPath;
    }
  }
  let wrappedCleanup: (() => Promise<void>) | null = null;
  let isSandboxed = false;

  if (options.sandboxed) {
    const provider = options.sandboxProvider ?? createSandboxProvider("auto");
    const probe = await provider.probe();
    if (probe.available) {
      const policy =
        options.sandboxPolicy ??
        buildDefaultSandboxPolicy(options.workspaceRoot, {
          env: childEnv,
        });
      const wrapped = await provider.wrap({ file, argv: args, cwd: cwdCheck.resolvedPath }, policy);
      file = wrapped.file;
      args = wrapped.argv;
      childEnv = wrapped.env ?? childEnv;
      wrappedCleanup = wrapped.cleanup;
      isSandboxed = true;
    }
  }

  return new Promise<ProcessRunResult>((resolve) => {
    const stdoutBuffer = new BoundedOutputBuffer(maxOutputBytes);
    const stderrBuffer = new BoundedOutputBuffer(maxOutputBytes);
    const stdoutDecoder = new StringDecoder("utf8");
    const stderrDecoder = new StringDecoder("utf8");
    let timedOut = false;
    let aborted = false;
    let timer: NodeJS.Timeout | null = null;
    let abortHandler: (() => void) | null = null;

    let child: import("node:child_process").ChildProcess;
    try {
      child = spawn(file, args, {
        cwd: cwdCheck.resolvedPath,
        env: childEnv,
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
        windowsHide: true,
        windowsVerbatimArguments,
      });
    } catch (err: unknown) {
      if (wrappedCleanup) {
        wrappedCleanup().catch(() => {});
      }
      const durationMs = Date.now() - start;
      resolve({
        ok: false,
        exitCode: null,
        signal: null,
        timedOut: false,
        stdout: "",
        stderr: (err as Error).message,
        truncated: false,
        durationMs,
        sandboxed: isSandboxed,
        error: (err as Error).message,
        code: "SPAWN_ERROR",
      });
      return;
    }

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        if (child.pid) {
          void killProcessTree(child.pid);
        }
      }, timeoutMs);
    }

    if (options.signal) {
      abortHandler = () => {
        aborted = true;
        if (child.pid) {
          void killProcessTree(child.pid);
        }
      };
      options.signal.addEventListener("abort", abortHandler, { once: true });
    }

    child.stdout?.on("data", (chunk: Buffer) => {
      stdoutBuffer.push(chunk);
      const decoded = stdoutDecoder.write(chunk);
      if (decoded.length > 0 && options.onOutput) {
        options.onOutput("stdout", decoded);
      }
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      stderrBuffer.push(chunk);
      const decoded = stderrDecoder.write(chunk);
      if (decoded.length > 0 && options.onOutput) {
        options.onOutput("stderr", decoded);
      }
    });

    child.on("close", async (exitCode, signal) => {
      if (timer) clearTimeout(timer);
      if (options.signal && abortHandler) {
        options.signal.removeEventListener("abort", abortHandler);
      }
      if (wrappedCleanup) {
        try {
          await wrappedCleanup();
        } catch {
          // ignore
        }
      }

      const trailingOut = stdoutDecoder.end();
      if (trailingOut.length > 0 && options.onOutput) {
        options.onOutput("stdout", trailingOut);
      }
      const trailingErr = stderrDecoder.end();
      if (trailingErr.length > 0 && options.onOutput) {
        options.onOutput("stderr", trailingErr);
      }

      const durationMs = Date.now() - start;

      const stdoutFinal = stdoutBuffer.finalize();
      const stderrFinal = stderrBuffer.finalize();

      // Run ANSI stripping and secret redaction only on bounded outputs
      const cleanStdout = redactSecrets(stripAnsi(stdoutFinal.text));
      const cleanStderr = redactSecrets(stripAnsi(stderrFinal.text));
      const isTruncated = stdoutFinal.truncated || stderrFinal.truncated;

      const timeoutSecondsLabel = `${Number((timeoutMs / 1000).toFixed(2))}s`;
      let hint: string | undefined;
      const combined = (cleanStdout + cleanStderr).trim();
      if (timedOut) {
        hint = `Command timed out after ${timeoutSecondsLabel}`;
        if (
          /(\?|:|>|\(y\/n\))\s*$/i.test(combined) ||
          /password/i.test(combined) ||
          /username/i.test(combined)
        ) {
          hint += "; command may be waiting for interactive input; use non-interactive flags";
        }
      }

      resolve({
        ok: !timedOut && !aborted,
        exitCode: timedOut ? null : exitCode,
        signal,
        timedOut,
        stdout: cleanStdout,
        stderr: cleanStderr,
        truncated: isTruncated,
        durationMs,
        sandboxed: isSandboxed,
        hint,
        error: timedOut
          ? `Command timed out after ${timeoutSecondsLabel}`
          : aborted
            ? "Command aborted"
            : undefined,
        code: timedOut ? "COMMAND_TIMEOUT" : aborted ? "ABORTED" : undefined,
      });
    });

    child.on("error", async (err) => {
      if (timer) clearTimeout(timer);
      if (options.signal && abortHandler) {
        options.signal.removeEventListener("abort", abortHandler);
      }
      if (wrappedCleanup) {
        try {
          await wrappedCleanup();
        } catch {
          // ignore
        }
      }
      const durationMs = Date.now() - start;
      const stdoutFinal = stdoutBuffer.finalize();
      resolve({
        ok: false,
        exitCode: null,
        signal: null,
        timedOut: false,
        stdout: redactSecrets(stripAnsi(stdoutFinal.text)),
        stderr: err.message,
        truncated: stdoutFinal.truncated,
        durationMs,
        sandboxed: isSandboxed,
        error: err.message,
        code: "EXEC_ERROR",
      });
    });
  });
}
