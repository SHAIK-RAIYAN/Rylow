import { execFile, execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import * as path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { promisify } from "node:util";
import { auditLog } from "./audit.js";
import { getSharedEgressProxy, proxyEnvironment } from "./egress-proxy.js";
import { findForbiddenEnvKeys } from "./env-policy.js";
import { createSandboxProvider } from "./index.js";
import { resolveInJail } from "./path-jail.js";
import { redactSecrets, StreamRedactor } from "./redact.js";
import {
  buildDefaultSandboxPolicy,
  DEFAULT_ALLOW_DOMAINS,
  type SandboxPolicy,
  type SandboxProvider,
} from "./types.js";

const execFileAsync = promisify(execFile);

let cachedWinShell: string | undefined;

/**
 * Resolves the Windows shell used for string commands: PowerShell 7 (`pwsh.exe`)
 * when it is on PATH, otherwise Windows PowerShell 5.1 (`powershell.exe`).
 * The result is cached for the lifetime of the process.
 */
function resolveWindowsShell(): string {
  if (cachedWinShell) return cachedWinShell;
  const pathVar = process.env.Path ?? process.env.PATH ?? "";
  for (const dir of pathVar.split(";")) {
    // PATH entries may be quoted.
    const trimmed = dir.trim().replace(/^"(.*)"$/, "$1");
    if (!trimmed || !path.win32.isAbsolute(trimmed)) continue;
    const candidate = path.win32.join(trimmed, "pwsh.exe");
    if (existsSync(candidate)) {
      cachedWinShell = candidate;
      return candidate;
    }
  }
  // Absolute path: libuv would otherwise look for a bare name in the workspace cwd first.
  cachedWinShell = path.win32.join(
    windowsSystemRoot(),
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  return cachedWinShell;
}

/** `%SystemRoot%`, falling back to the stock location. */
function windowsSystemRoot(): string {
  return process.env.SystemRoot || process.env.SYSTEMROOT || "C:Windows";
}

let cachedPosixShell: string | undefined;

/**
 * Shell for string commands on POSIX: always bash (or sh), never $SHELL. The classifier
 * parses bash syntax, so running zsh or fish would let =(cmd) or (cmd) forms execute
 * commands the classifier never saw.
 */
function resolvePosixShell(): string {
  if (cachedPosixShell) return cachedPosixShell;
  cachedPosixShell = existsSync("/bin/bash") ? "/bin/bash" : "/bin/sh";
  return cachedPosixShell;
}

export interface ShellInfo {
  /** Short shell name, e.g. `pwsh`, `powershell`, `bash`, `zsh`, `sh`. */
  name: string;
  /** Executable used to run string commands. */
  path: string;
  /** Whether `cmd1 && cmd2` is valid syntax in this shell. */
  supportsAndAnd: boolean;
}

/**
 * Describes the shell that `runProcess` uses for string commands on this host.
 */
export function getShellInfo(): ShellInfo {
  if (process.platform === "win32") {
    const shellPath = resolveWindowsShell();
    const isPwsh = path.win32.basename(shellPath).toLowerCase() === "pwsh.exe";
    return {
      name: isPwsh ? "pwsh" : "powershell",
      path: shellPath,
      supportsAndAnd: isPwsh,
    };
  }
  const shellPath = resolvePosixShell();
  return { name: path.posix.basename(shellPath), path: shellPath, supportsAndAnd: true };
}

/**
 * PowerShell preamble: force UTF-8 (no BOM) on the console streams so non-ASCII output
 * decodes correctly, and keep going after non-terminating errors like a POSIX shell.
 */
const POWERSHELL_PREFIX =
  "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);" +
  "$OutputEncoding=[Text.UTF8Encoding]::new($false);" +
  "$ErrorActionPreference='Continue';" +
  "$global:LASTEXITCODE=0;";

/**
 * PowerShell epilogue: propagate the status of the last statement as the process exit code.
 * `$?` is captured first because evaluating any expression resets it. A failed native
 * command reports its own exit code; a failed cmdlet reports 1. On a new line so a trailing
 * `# comment` in the user's command cannot swallow it.
 */
const POWERSHELL_SUFFIX =
  "\n$__rylowOk=$?; if ($__rylowOk) { exit 0 } elseif ($LASTEXITCODE) { exit $LASTEXITCODE } else { exit 1 }";

export function buildWindowsShellArgs(command: string): string[] {
  return [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-Command",
    `${POWERSHELL_PREFIX}${command}${POWERSHELL_SUFFIX}`,
  ];
}

export interface WindowsShellChoice {
  file: string;
  /** Builds the argument list for a command string. */
  args: (command: string) => string[];
  kind: "pwsh" | "powershell" | "cmd" | "gitbash" | "custom";
}

export interface WindowsShellDeps {
  env?: Record<string, string | undefined> | undefined;
  exists?: ((p: string) => boolean) | undefined;
}

/**
 * Resolves `settings.shell.windowsShell` to an absolute executable. "pwsh" (the default) and
 * undefined keep the old behaviour: PowerShell 7 on PATH, else Windows PowerShell 5.1.
 * Accepted values: pwsh, powershell, cmd, gitbash, or an absolute path to an .exe. Anything
 * else is rejected (returns an error string); nothing is ever looked up in the workspace cwd.
 */
export function resolveWindowsShellChoice(
  choice: string | undefined,
  deps: WindowsShellDeps = {},
): WindowsShellChoice | { error: string } {
  const env = deps.env ?? process.env;
  const exists = deps.exists ?? existsSync;
  const root = env.SystemRoot || env.SYSTEMROOT || "C:Windows";
  const sys32 = path.win32.join(root, "System32");
  const powershell5 = path.win32.join(sys32, "WindowsPowerShell", "v1.0", "powershell.exe");
  const psArgs = (command: string) => buildWindowsShellArgs(command);

  if (choice === undefined || choice === "auto" || choice === "pwsh") {
    // Mirrors resolveWindowsShell() but with injectable env/exists.
    const pathVar = env.Path ?? env.PATH ?? "";
    for (const dir of pathVar.split(";")) {
      const d = dir.trim().replace(/^"(.*)"$/, "$1");
      if (!d || !path.win32.isAbsolute(d)) continue;
      const candidate = path.win32.join(d, "pwsh.exe");
      if (exists(candidate)) return { file: candidate, args: psArgs, kind: "pwsh" };
    }
    return { file: powershell5, args: psArgs, kind: "powershell" };
  }
  if (choice === "powershell") return { file: powershell5, args: psArgs, kind: "powershell" };
  if (choice === "cmd") {
    return {
      file: path.win32.join(sys32, "cmd.exe"),
      args: (command) => ["/d", "/s", "/c", command],
      kind: "cmd",
    };
  }
  if (choice === "gitbash") {
    const candidates = [
      env.ProgramFiles && path.win32.join(env.ProgramFiles, "Git", "bin", "bash.exe"),
      env["ProgramFiles(x86)"] &&
        path.win32.join(env["ProgramFiles(x86)"], "Git", "bin", "bash.exe"),
      env.LOCALAPPDATA && path.win32.join(env.LOCALAPPDATA, "Programs", "Git", "bin", "bash.exe"),
    ].filter((c): c is string => typeof c === "string" && c.length > 0);
    const found = candidates.find((c) => exists(c));
    if (!found) return { error: "SHELL_NOT_FOUND: Git Bash (Git\bin\bash.exe) is not installed" };
    return { file: found, args: (command) => ["-c", command], kind: "gitbash" };
  }
  if (path.win32.isAbsolute(choice) && /\.exe$/i.test(choice)) {
    if (!exists(choice)) return { error: `SHELL_NOT_FOUND: ${choice} does not exist` };
    const base = path.win32.basename(choice).toLowerCase();
    if (base === "cmd.exe") {
      return { file: choice, args: (command) => ["/d", "/s", "/c", command], kind: "custom" };
    }
    if (base === "pwsh.exe" || base === "powershell.exe") {
      return { file: choice, args: psArgs, kind: "custom" };
    }
    return { file: choice, args: (command) => ["-c", command], kind: "custom" };
  }
  return {
    error: `SHELL_INVALID: windowsShell must be pwsh, powershell, cmd, gitbash or an absolute .exe path (got '${choice.slice(0, 80)}')`,
  };
}

let loginPathPromise: Promise<string | undefined> | undefined;

/**
 * Captures the PATH a POSIX login shell would set up (profile, nvm, brew, ...) once per
 * process, so commands can run with a plain `-c` shell instead of a slow, noisy login shell.
 * Resolves to undefined when capture fails; callers then keep the inherited PATH.
 */
export function getLoginShellPath(): Promise<string | undefined> {
  if (process.platform === "win32") return Promise.resolve(undefined);
  if (!loginPathPromise) {
    const shellPath = process.env.SHELL || resolvePosixShell();
    loginPathPromise = execFileAsync(shellPath, ["-lc", 'printf %s "$PATH"'], {
      timeout: 3000,
      windowsHide: true,
      encoding: "utf8",
    })
      .then(({ stdout }) => {
        const value = stdout.trim();
        return value && !value.includes("\n") ? value : undefined;
      })
      .catch(() => undefined);
  }
  return loginPathPromise;
}

export interface ProcessRunOptions {
  command: string | string[];
  cwd?: string | undefined;
  workspaceRoot: string;
  timeoutMs?: number | undefined;
  env?: Record<string, string> | undefined;
  /** settings.shell.windowsShell: pwsh (default), powershell, cmd, gitbash or an absolute .exe path. */
  windowsShell?: string | undefined;
  envPassthrough?: string[] | undefined;
  maxOutputBytes?: number | undefined; // default 30KB
  sandboxed?: boolean | undefined;
  sandboxProvider?: SandboxProvider | undefined;
  sandboxPolicy?: SandboxPolicy | undefined;
  /** Network mode for the default sandbox policy (ignored when sandboxPolicy is given). */
  sandboxNetwork?: "off" | "allowlist" | "on" | undefined;
  /** Refuse to run (SANDBOX_UNAVAILABLE) instead of running unsandboxed when the sandbox cannot start. */
  requireSandbox?: boolean | undefined;
  signal?: AbortSignal | undefined;
  /** Called with each decoded (and redacted) chunk as the process produces it. */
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
  durationMs: number;
  sandboxed: boolean;
  hint?: string | undefined;
  error?: string | undefined;
  code?: string | undefined;
}

/**
 * Environment variables a child process may inherit from the parent. Stored uppercased.
 * Windows env names are case-insensitive (the real env has `Path`, `ComSpec`,
 * `ProgramFiles`), so on win32 keys are compared uppercased. On POSIX names are
 * case-sensitive and compared exactly; the lowercase proxy variants are listed in
 * POSIX_LOWERCASE_ENV_ALLOWLIST.
 */
const DEFAULT_ENV_ALLOWLIST: ReadonlySet<string> = new Set([
  // Windows system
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
  "COMMONPROGRAMFILES(X86)",
  "COMMONPROGRAMW6432",
  "PSMODULEPATH",
  "PROCESSOR_ARCHITECTURE",
  "NUMBER_OF_PROCESSORS",
  "USERNAME",
  "USERDOMAIN",
  "HOMEDRIVE",
  "HOMEPATH",
  "OS",
  // POSIX session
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
  // Network / TLS
  "SSH_AUTH_SOCK",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  // Toolchains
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
  // XDG
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "XDG_DATA_HOME",
  "XDG_RUNTIME_DIR",
]);

/** Conventional lowercase spellings that POSIX tools also read. */
const POSIX_LOWERCASE_ENV_ALLOWLIST: ReadonlySet<string> = new Set([
  "http_proxy",
  "https_proxy",
  "no_proxy",
]);

/**
 * Model-provider API key variables (mirrors PROVIDER_ENV_VARS in @rylow/ai, which the
 * sandbox layer cannot import). These are never handed to a child process, not even via
 * envPassthrough or a caller-supplied env: the agent's shell must never see API keys.
 * A cross-check test in @rylow/cli (provider-env-drift) fails if this list and PROVIDER_ENV_VARS diverge.
 */
export const PROVIDER_API_KEY_ENV_VARS: ReadonlySet<string> = new Set([
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "XAI_API_KEY",
  "DEEPSEEK_API_KEY",
  "MISTRAL_API_KEY",
  "DASHSCOPE_API_KEY",
  "MOONSHOT_API_KEY",
  "KIMI_API_KEY",
  "ZAI_API_KEY",
  "COHERE_API_KEY",
  "GROQ_API_KEY",
  "TOGETHER_API_KEY",
  "FIREWORKS_API_KEY",
  "CEREBRAS_API_KEY",
  "OPENROUTER_API_KEY",
  "OLLAMA_API_KEY",
]);

const SECRET_ENV_PATTERNS = [
  /api[_-]?key/i,
  /(^|_)KEY($|_)/i,
  /(^|_)TOKEN($|_)/i,
  /secret/i,
  /passw(or)?d/i,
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
  for (const pat of SECRET_ENV_PATTERNS) {
    if (pat.test(key)) return true;
  }
  return false;
}

/** True for model-provider API key variables, which are never passed to children. */
export function isProviderApiKeyEnvVar(key: string): boolean {
  return PROVIDER_API_KEY_ENV_VARS.has(key.toUpperCase());
}

export interface BuildChildEnvironmentOptions {
  /** Parent environment to filter. Defaults to process.env. */
  baseEnv?: NodeJS.ProcessEnv | Record<string, string | undefined> | undefined;
  /** Platform whose env-name semantics apply. Defaults to process.platform. */
  platform?: NodeJS.Platform | undefined;
}

/**
 * Builds safe child environment conforming to allowlist and redaction rules.
 */
export function buildChildEnvironment(
  customEnv?: Record<string, string>,
  envPassthrough?: string[],
  options?: BuildChildEnvironmentOptions,
): Record<string, string> {
  const platform = options?.platform ?? process.platform;
  const baseEnv = options?.baseEnv ?? process.env;
  const caseInsensitive = platform === "win32";
  const norm = (key: string): string => (caseInsensitive ? key.toUpperCase() : key);

  const result: Record<string, string> = {};
  const passthroughSet = new Set((envPassthrough ?? []).map(norm));

  const isAllowlisted = (key: string): boolean =>
    caseInsensitive
      ? DEFAULT_ENV_ALLOWLIST.has(key.toUpperCase())
      : DEFAULT_ENV_ALLOWLIST.has(key) || POSIX_LOWERCASE_ENV_ALLOWLIST.has(key);

  for (const [key, val] of Object.entries(baseEnv)) {
    if (val === undefined) continue;
    if (isProviderApiKeyEnvVar(key)) continue;

    const isPassthrough = passthroughSet.has(norm(key));
    if (!isAllowlisted(key) && !isPassthrough) continue;
    if (isSecretEnvVar(key) && !isPassthrough) {
      continue; // Never pass secret variables unless explicitly in passthrough
    }
    result[key] = val;
  }

  // Merge custom caller environment (excluding secrets unless allowed)
  if (customEnv) {
    for (const [k, v] of Object.entries(customEnv)) {
      if (isProviderApiKeyEnvVar(k)) continue;
      if (isSecretEnvVar(k) && !passthroughSet.has(norm(k))) {
        continue;
      }
      if (caseInsensitive) {
        // Avoid duplicate keys differing only in case (e.g. `Path` and `PATH`).
        for (const existing of Object.keys(result)) {
          if (existing.toUpperCase() === k.toUpperCase()) delete result[existing];
        }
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
 * Collects a child-process stream within a byte budget: the first 30% of the cap is kept
 * as a head, the last 70% as a rolling tail, and everything in between is counted and
 * dropped. Memory stays bounded no matter how much the process prints.
 */
export class BoundedOutput {
  private readonly headCap: number;
  private readonly tailCap: number;
  private readonly head: Buffer[] = [];
  private headLen = 0;
  private tail: Buffer[] = [];
  private tailLen = 0;
  private total = 0;

  constructor(maxBytes: number) {
    this.headCap = Math.floor(maxBytes * 0.3);
    this.tailCap = Math.max(0, maxBytes - this.headCap);
  }

  push(text: string): void {
    if (!text) return;
    let buf = Buffer.from(text, "utf8");
    this.total += buf.length;

    if (this.headLen < this.headCap) {
      const take = Math.min(this.headCap - this.headLen, buf.length);
      this.head.push(buf.subarray(0, take));
      this.headLen += take;
      buf = buf.subarray(take);
    }
    if (buf.length === 0) return;

    this.tail.push(buf);
    this.tailLen += buf.length;
    while (this.tailLen > this.tailCap) {
      const first = this.tail[0];
      if (!first) break;
      const excess = this.tailLen - this.tailCap;
      if (first.length <= excess) {
        this.tail.shift();
        this.tailLen -= first.length;
      } else {
        this.tail[0] = first.subarray(excess);
        this.tailLen -= excess;
      }
    }
  }

  /** Bytes received but not kept. */
  get omittedBytes(): number {
    return this.total - this.headLen - this.tailLen;
  }

  finish(): { text: string; truncated: boolean } {
    const head = Buffer.concat(this.head);
    const tail = Buffer.concat(this.tail);
    const omitted = this.omittedBytes;
    if (omitted === 0) {
      return { text: Buffer.concat([head, tail]).toString("utf8"), truncated: false };
    }
    // Cut points can land inside a multi-byte character: drop the partial character at the
    // end of the head and the orphaned continuation bytes at the start of the tail.
    const headText = new StringDecoder("utf8").write(head);
    let tailStart = 0;
    while (tailStart < tail.length && ((tail[tailStart] ?? 0) & 0xc0) === 0x80) tailStart++;
    const tailText = tail.subarray(tailStart).toString("utf8");
    return { text: `${headText}\n…[${omitted} bytes omitted]…\n${tailText}`, truncated: true };
  }
}

/** Pids of spawned commands that have not closed yet; swept when this process exits. */
const liveChildren = new Set<number>();
let exitSweepInstalled = false;

/** Synchronous tree kill for the process 'exit' handler (async work never runs there). */
function killLiveChildrenSync(): void {
  for (const pid of liveChildren) {
    try {
      if (process.platform === "win32") {
        execFileSync(
          path.win32.join(windowsSystemRoot(), "System32", "taskkill.exe"),
          ["/pid", String(pid), "/T", "/F"],
          { windowsHide: true, stdio: "ignore", timeout: 5000 },
        );
      } else {
        process.kill(-pid, "SIGKILL");
      }
    } catch {
      // already gone
    }
  }
  liveChildren.clear();
}

function trackChild(pid: number | undefined): void {
  if (pid === undefined) return;
  liveChildren.add(pid);
  if (!exitSweepInstalled) {
    exitSweepInstalled = true;
    process.once("exit", killLiveChildrenSync);
  }
}

/**
 * Kills a process and all its child processes across platforms.
 */
export async function killProcessTree(pid: number): Promise<void> {
  if (process.platform === "win32") {
    try {
      // Absolute path through execFile: no cmd.exe, no lookup in the workspace cwd.
      await execFileAsync(
        path.win32.join(windowsSystemRoot(), "System32", "taskkill.exe"),
        ["/pid", String(pid), "/T", "/F"],
        { windowsHide: true },
      );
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
      }, 500).unref();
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
 * Characters cmd.exe interprets even inside an argument (quotes, command separators,
 * redirection, escapes, variable expansion, line breaks). Args containing them are rejected
 * on the .cmd/.bat path instead of attempting full cmd.exe escaping.
 */
const UNSAFE_CMD_ARG = /["&|<>^%\r\n]/;

/**
 * Quotes an argv for `cmd.exe /d /s /c "<line>"`. Every element must already be free of
 * cmd metacharacters (see UNSAFE_CMD_ARG). Elements with whitespace or cmd delimiters are
 * wrapped in double quotes; the whole line is wrapped once more because `/s` strips the
 * outermost pair.
 */
export function quoteCmdArgs(argv: string[]): string {
  const parts = argv.map((arg) => {
    if (UNSAFE_CMD_ARG.test(arg)) {
      throw new Error(`argument contains a cmd.exe metacharacter: ${JSON.stringify(arg)}`);
    }
    return arg === "" || /[\s(),;=]/.test(arg) ? `"${arg}"` : arg;
  });
  return `"${parts.join(" ")}"`;
}

function lookupEnv(env: Record<string, string>, name: string): string | undefined {
  const upper = name.toUpperCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === upper) return value;
  }
  return undefined;
}

/**
 * Finds the file Windows would launch for `file`, trying each PATHEXT extension when the
 * name has none. Bare names are searched along PATH only; names with a directory part are
 * resolved against cwd. Returns undefined when nothing matches.
 */
export function findWindowsExecutable(
  file: string,
  env: Record<string, string>,
  cwd: string,
): string | undefined {
  const hasDir = /[\\/]/.test(file);
  const exts = path.win32.extname(file)
    ? [""]
    : (lookupEnv(env, "PATHEXT") ?? ".COM;.EXE;.BAT;.CMD")
        .split(";")
        .map((e) => e.trim())
        .filter(Boolean);
  const dirs = hasDir
    ? [""]
    : (lookupEnv(env, "PATH") ?? "")
        .split(";")
        .map((d) => d.trim().replace(/^"(.*)"$/, "$1"))
        .filter(Boolean);
  for (const dir of dirs) {
    const base = hasDir ? path.win32.resolve(cwd, file) : path.win32.join(dir, file);
    for (const ext of exts) {
      const candidate = base + ext;
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

export type WindowsCommandResolution =
  | { ok: true; file: string; args: string[]; windowsVerbatimArguments: boolean }
  | { ok: false; code: "UNSAFE_CMD_ARGUMENT"; error: string };

/**
 * Makes an argv-form command spawnable on Windows. `npm`, `npx`, `pnpm`, ... are `.cmd`
 * shims, which Node refuses to spawn without a shell (CVE-2024-27980). Those are run
 * through `cmd.exe /d /v:off /s /c` with verbatim, pre-quoted arguments; any argument
 * carrying a cmd metacharacter is rejected rather than escaped.
 */
export function resolveWindowsCommand(
  file: string,
  args: string[],
  options: { env: Record<string, string>; cwd: string },
): WindowsCommandResolution {
  const resolved = findWindowsExecutable(file, options.env, options.cwd) ?? file;
  if (!/\.(cmd|bat)$/i.test(resolved)) {
    return { ok: true, file: resolved, args, windowsVerbatimArguments: false };
  }
  let line: string;
  try {
    line = quoteCmdArgs([resolved, ...args]);
  } catch (err) {
    return {
      ok: false,
      code: "UNSAFE_CMD_ARGUMENT",
      error: `Refusing to run '${path.win32.basename(resolved)}' through cmd.exe: ${(err as Error).message}. Remove the character or run the command as a shell string instead.`,
    };
  }
  const comSpec = lookupEnv(options.env, "ComSpec") ?? process.env.ComSpec ?? "cmd.exe";
  return {
    ok: true,
    file: comSpec,
    args: ["/d", "/v:off", "/s", "/c", line],
    windowsVerbatimArguments: true,
  };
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

  // The model may not set variables that load or run code (LD_PRELOAD, NODE_OPTIONS, PATH, GIT_*...).
  const forbiddenEnv = findForbiddenEnvKeys(options.env);
  if (forbiddenEnv.length > 0) {
    auditLog({ type: "env_forbidden", keys: forbiddenEnv });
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
      error: `ENV_FORBIDDEN: these env variables cannot be set: ${forbiddenEnv.join(", ")}`,
      code: "ENV_FORBIDDEN",
    };
  }

  // Resolve spawn parameters
  let file: string;
  let args: string[];

  if (Array.isArray(options.command)) {
    file = options.command[0] ?? "";
    args = options.command.slice(1);
  } else {
    const isWindows = process.platform === "win32";
    if (isWindows && (!options.windowsShell || options.windowsShell === "pwsh")) {
      // Default: cached lookup (PowerShell 7 on PATH, else Windows PowerShell 5.1).
      file = resolveWindowsShell();
      args = buildWindowsShellArgs(options.command);
    } else if (isWindows) {
      const choice = resolveWindowsShellChoice(options.windowsShell);
      if ("error" in choice) {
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
          error: choice.error,
          code: choice.error.split(":")[0] ?? "SHELL_INVALID",
        };
      }
      file = choice.file;
      args = choice.args(options.command);
    } else {
      file = resolvePosixShell();
      args = ["-c", options.command];
    }
  }

  let childEnv = buildChildEnvironment(options.env, options.envPassthrough);
  if (process.platform !== "win32" && options.env?.PATH === undefined) {
    const loginPath = await getLoginShellPath();
    if (loginPath) childEnv.PATH = loginPath;
  }
  let windowsVerbatimArguments = false;

  if (Array.isArray(options.command) && process.platform === "win32") {
    const resolved = resolveWindowsCommand(file, args, {
      env: childEnv,
      cwd: cwdCheck.resolvedPath,
    });
    if (!resolved.ok) {
      return {
        ok: false,
        exitCode: null,
        signal: null,
        timedOut: false,
        stdout: "",
        stderr: "",
        truncated: false,
        durationMs: Date.now() - start,
        sandboxed: false,
        error: `${resolved.code}: ${resolved.error}`,
        code: resolved.code,
      };
    }
    file = resolved.file;
    args = resolved.args;
    windowsVerbatimArguments = resolved.windowsVerbatimArguments;
  }

  let wrappedCleanup: (() => Promise<void>) | null = null;
  let isSandboxed = false;

  if (options.sandboxed) {
    const provider = options.sandboxProvider ?? createSandboxProvider("auto");
    const probe = await provider.probe();
    if (!probe.available && options.requireSandbox) {
      return {
        ok: false,
        exitCode: null,
        signal: null,
        timedOut: false,
        stdout: "",
        stderr: "",
        truncated: false,
        durationMs: Date.now() - start,
        sandboxed: false,
        error: `SANDBOX_UNAVAILABLE: sandbox.enabled is "on" but the OS sandbox cannot start (${probe.reason ?? "unknown reason"}).`,
        code: "SANDBOX_UNAVAILABLE",
      };
    }
    if (!probe.available) {
      auditLog({ type: "sandbox_fallback", reason: probe.reason ?? "unavailable" });
    }
    if (probe.available && provider.innerShell && typeof options.command === "string") {
      // Container / WSL: the command runs in a POSIX shell inside, not the host shell.
      file = provider.innerShell.file;
      args = provider.innerShell.args(options.command);
      windowsVerbatimArguments = false;
    } else if (probe.available && provider.innerShell && Array.isArray(options.command)) {
      file = options.command[0] ?? "";
      args = options.command.slice(1);
      windowsVerbatimArguments = false;
    }
    if (probe.available) {
      let proxyPort: number | undefined;
      if (
        !options.sandboxPolicy &&
        options.sandboxNetwork === "allowlist" &&
        provider.enforcesAllowlist
      ) {
        const proxy = await getSharedEgressProxy();
        proxyPort = proxy.port;
        childEnv = { ...childEnv, ...proxyEnvironment(proxy) };
      }
      const policy =
        options.sandboxPolicy ??
        buildDefaultSandboxPolicy(options.workspaceRoot, {
          env: childEnv,
          ...(options.sandboxNetwork
            ? {
                network: {
                  mode: options.sandboxNetwork,
                  allowDomains: [...DEFAULT_ALLOW_DOMAINS],
                  denyDomains: [],
                  ...(proxyPort ? { proxyPort } : {}),
                },
              }
            : {}),
        });
      const wrapped = await provider.wrap({ file, argv: args, cwd: cwdCheck.resolvedPath }, policy);
      file = wrapped.file;
      args = wrapped.argv;
      childEnv = wrapped.env ?? childEnv;
      wrappedCleanup = wrapped.cleanup;
      isSandboxed = true;
    }
  }

  if (options.signal?.aborted) {
    if (wrappedCleanup) {
      await wrappedCleanup().catch(() => {});
    }
    return {
      ok: false,
      exitCode: null,
      signal: null,
      timedOut: false,
      stdout: "",
      stderr: "",
      truncated: false,
      durationMs: Date.now() - start,
      sandboxed: isSandboxed,
      error: "CANCELLED: Command cancelled before it started",
      code: "CANCELLED",
    };
  }

  return new Promise<ProcessRunResult>((resolve) => {
    const stdoutBuf = new BoundedOutput(maxOutputBytes);
    const stderrBuf = new BoundedOutput(maxOutputBytes);
    const stdoutDecoder = new StringDecoder("utf8");
    const stderrDecoder = new StringDecoder("utf8");
    let timedOut = false;
    let settled = false;
    let timer: NodeJS.Timeout | null = null;
    let forceCloseTimer: NodeJS.Timeout | null = null;
    let onAbort: (() => void) | null = null;

    const streamRedactors = { stdout: new StreamRedactor(), stderr: new StreamRedactor() };
    const notify = (stream: "stdout" | "stderr", text: string): void => {
      if (!text || !options.onOutput) return;
      try {
        options.onOutput(stream, text);
      } catch {
        // A failing UI callback must not break command execution.
      }
    };
    const emit = (stream: "stdout" | "stderr", text: string): void => {
      if (!text) return;
      (stream === "stdout" ? stdoutBuf : stderrBuf).push(text);
      // Live output is redacted across chunk boundaries; the tail is held until more arrives.
      if (options.onOutput) notify(stream, streamRedactors[stream].push(text));
    };

    const finish = async (result: ProcessRunResult): Promise<void> => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (forceCloseTimer) clearTimeout(forceCloseTimer);
      if (onAbort) options.signal?.removeEventListener("abort", onAbort);
      if (wrappedCleanup) {
        try {
          await wrappedCleanup();
        } catch {
          // ignore
        }
      }
      resolve(result);
    };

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
      void finish({
        ok: false,
        exitCode: null,
        signal: null,
        timedOut: false,
        stdout: "",
        stderr: (err as Error).message,
        truncated: false,
        durationMs: Date.now() - start,
        sandboxed: isSandboxed,
        error: (err as Error).message,
        code: "SPAWN_ERROR",
      });
      return;
    }

    trackChild(child.pid);
    const childPid = child.pid;
    const killTree = async (): Promise<void> => {
      if (child.pid) {
        await killProcessTree(child.pid);
      }
      if (settled) return;
      // If a stray grandchild still holds the pipes open, stop waiting for it.
      forceCloseTimer = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
      }, 2000);
      forceCloseTimer.unref?.();
    };

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        void killTree();
      }, timeoutMs);
    }

    if (options.signal) {
      onAbort = () => {
        void killTree();
      };
      options.signal.addEventListener("abort", onAbort, { once: true });
    }

    child.stdout?.on("data", (chunk: Buffer) => {
      emit("stdout", stdoutDecoder.write(chunk));
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      emit("stderr", stderrDecoder.write(chunk));
    });

    child.on("close", (exitCode, signal) => {
      if (childPid !== undefined) liveChildren.delete(childPid);
      emit("stdout", stdoutDecoder.end());
      emit("stderr", stderrDecoder.end());
      notify("stdout", streamRedactors.stdout.flush());
      notify("stderr", streamRedactors.stderr.flush());
      const durationMs = Date.now() - start;

      // ANSI stripping and redaction run on the bounded text only.
      const out = stdoutBuf.finish();
      const err = stderrBuf.finish();
      const cleanStdout = redactSecrets(stripAnsi(out.text));
      const cleanStderr = redactSecrets(stripAnsi(err.text));
      const isTruncated = out.truncated || err.truncated;

      let hint: string | undefined;
      const combined = (cleanStdout + cleanStderr).trim();
      if (
        timedOut &&
        (/(\?|:|>|\(y\/n\))\s*$/i.test(combined) ||
          /password/i.test(combined) ||
          /username/i.test(combined))
      ) {
        hint = "Command may be waiting for interactive input; use non-interactive flags";
      }

      const timeoutSecs = Math.round((timeoutMs / 1000) * 10) / 10;
      if (options.signal?.aborted && !timedOut) {
        void finish({
          ok: false,
          exitCode,
          signal,
          timedOut: false,
          stdout: cleanStdout,
          stderr: cleanStderr,
          truncated: isTruncated,
          durationMs,
          sandboxed: isSandboxed,
          error: "CANCELLED: Command was cancelled",
          code: "CANCELLED",
        });
        return;
      }
      void finish({
        ok: !timedOut,
        exitCode: timedOut ? null : exitCode,
        signal,
        timedOut,
        stdout: cleanStdout,
        stderr: cleanStderr,
        truncated: isTruncated,
        durationMs,
        sandboxed: isSandboxed,
        hint,
        error: timedOut ? `COMMAND_TIMEOUT: Command timed out after ${timeoutSecs}s` : undefined,
        code: timedOut ? "COMMAND_TIMEOUT" : undefined,
      });
    });

    child.on("error", (err) => {
      const out = stdoutBuf.finish();
      void finish({
        ok: false,
        exitCode: null,
        signal: null,
        timedOut: false,
        stdout: redactSecrets(stripAnsi(out.text)),
        stderr: err.message,
        truncated: out.truncated,
        durationMs: Date.now() - start,
        sandboxed: isSandboxed,
        error: err.message,
        code: "EXEC_ERROR",
      });
    });
  });
}
