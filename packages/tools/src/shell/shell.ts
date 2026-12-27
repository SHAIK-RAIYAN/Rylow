import * as path from "node:path";
import {
  defineToolContract,
  type RiskLevel,
  type ToolContract,
  type ToolExecutionResult,
} from "@rylow/protocol";
import {
  type ClassifierOptions,
  canonicalWorkspaceRoot,
  classifyCommand,
  getShellInfo,
  type ProcessRunResult,
  runProcess,
  type SandboxProvider,
} from "@rylow/sandbox";
import { z } from "zod";
import { cwdAfterCommand, defaultShellCwd, jailedRelDir, type ShellCwdStore } from "./cwd.js";
import { defaultShellJobs, type JobRunner, type ShellJobs } from "./jobs.js";

/** Human name of the shell that string commands really run in on this host. */
function shellLabel(): string {
  const { name } = getShellInfo();
  if (name === "pwsh") return "PowerShell 7 (pwsh)";
  if (name === "powershell") return "Windows PowerShell 5.1";
  return name;
}
const SHELL_LABEL = shellLabel();

export const shellInputSchema = z.object({
  command: z
    .union([z.string(), z.array(z.string()).min(1)])
    .describe(
      `Command to run in ${SHELL_LABEL}, as one string; or an argv array to run a program directly without a shell. Non-interactive; stdin is closed.`,
    ),
  cwd: z
    .string()
    .optional()
    .describe("Workspace-relative working directory (default: workspace root)."),
  timeoutMs: z
    .number()
    .int()
    .min(1000)
    .max(1_800_000)
    .optional()
    .describe("Timeout in milliseconds (default 120000, max 1800000)."),
  description: z
    .string()
    .max(200)
    .describe("REQUIRED. 5-10 word summary of what this command does, shown to the user."),
  env: z
    .record(z.string(), z.string())
    .optional()
    .describe("Extra environment variables for this command."),
  background: z
    .union([z.boolean(), z.literal("auto")])
    .optional()
    .describe(
      "true: start the command and return at once with a job id (dev servers, watchers). 'auto': wait up to the timeout, then leave it running as a job instead of killing it. Dev servers and watchers (npm run dev, --watch) already behave like 'auto'. Read a job with shell_status or shell_output, stop it with shell_kill.",
    ),
  inactivityTimeoutMs: z
    .number()
    .int()
    .min(1000)
    .max(1_800_000)
    .optional()
    .describe("Stop the command when it prints nothing for this long (a hung prompt)."),
});
export type ShellInput = z.infer<typeof shellInputSchema>;

export const shellOutputSchema = z.object({
  exitCode: z.number().nullable(),
  signal: z.string().nullable(),
  timedOut: z.boolean(),
  stdout: z.string(),
  stderr: z.string(),
  truncated: z.boolean(),
  artifactId: z.string().optional(),
  durationMs: z.number(),
  sandboxed: z.boolean(),
  hint: z.string().optional(),
  /** Set when the command was started with background: true. */
  jobId: z.string().optional(),
  /** Workspace-relative directory the command ran in, when not the workspace root. */
  cwd: z.string().optional(),
});
export type ShellOutput = z.infer<typeof shellOutputSchema>;

/** What a shell risk classifier receives: the whole call, not only the command text. */
export interface ShellRiskRequest {
  command: string | string[];
  env?: Record<string, string> | undefined;
  cwd?: string | undefined;
  workspaceRoot?: string | undefined;
}
export type ShellRiskClassifier = (req: ShellRiskRequest) => RiskLevel;

const RISK_ORDER: RiskLevel[] = ["R0", "R1", "R2", "R3"];
const maxRisk = (a: RiskLevel, b: RiskLevel): RiskLevel =>
  RISK_ORDER.indexOf(a) >= RISK_ORDER.indexOf(b) ? a : b;

/**
 * Variables that make a process load or run code of the caller's choosing. Setting one next
 * to an otherwise harmless command (ls, git diff) is code execution.
 */
const CODE_EXEC_ENV =
  /^(LD_|DYLD_|BASH_ENV$|ENV$|NODE_OPTIONS$|NODE_PATH$|PATH$|PATHEXT$|COMSPEC$|PSMODULEPATH$|PYTHON|PERL5|RUBY|GEM_|JAVA_TOOL_OPTIONS$|_JAVA_OPTIONS$|PROMPT_COMMAND$|PS4$|IFS$|SHELLOPTS$|BASHOPTS$|ZDOTDIR$|GIT_|RUSTC|CARGO_|NPM_CONFIG_|HOME$|XDG_CONFIG_HOME$)/i;

/** Floor for the env a call sets: code-executing keys are R3, anything else is R2. */
function envRiskFloor(env: Record<string, string> | undefined): RiskLevel {
  const keys = Object.keys(env ?? {});
  if (keys.length === 0) return "R0";
  return keys.some((k) => CODE_EXEC_ENV.test(k)) ? "R3" : "R2";
}

let classifierOptions: Pick<ClassifierOptions, "safeCommands" | "dangerousCommands"> = {};

/** Applies settings.shell.safeCommands / dangerousCommands to the shell tool's classifier. */
export function setShellClassifierOptions(
  opts: Pick<ClassifierOptions, "safeCommands" | "dangerousCommands">,
): void {
  classifierOptions = { ...opts };
}

/**
 * Default classifier. It hands the sandbox classifier the whole call ({command, env, cwd}) so
 * an env-aware classifier can use it, and applies the env floor on top, so a call never
 * ranks below what its env allows.
 */
export const defaultShellRiskClassifier: ShellRiskClassifier = (req) => {
  const options = {
    workspaceRoot: req.workspaceRoot,
    env: req.env,
    cwd: req.cwd,
    ...classifierOptions,
  } as ClassifierOptions;
  return maxRisk(classifyCommand(req.command, options).risk, envRiskFloor(req.env));
};

let activeClassifier: ShellRiskClassifier = defaultShellRiskClassifier;

/** Replaces the classifier (the sandbox/policy lane installs its env-aware one here). */
export function setShellRiskClassifier(fn: ShellRiskClassifier | undefined): void {
  activeClassifier = fn ?? defaultShellRiskClassifier;
}

/** Commands that wait for a person at a terminal. They would only burn the timeout. */
const INTERACTIVE_PATTERNS: Array<{ re: RegExp; advice: string }> = [
  {
    re: /^(vim?|nvim|nano|emacs|less|more|top|htop|man)(\s|$)/i,
    advice: "Use read_file or grep to look at files.",
  },
  {
    re: /^git\s+(rebase\s+(-i|--interactive)|add\s+(-p|-i|--patch|--interactive))\b/i,
    advice: "Use the non-interactive form (for example git add <paths>).",
  },
  {
    re: /^git\s+commit(?!.*\s(-[a-zA-Z]*m\b|--message|-F|--file|--no-edit|-C|-c)\b)/i,
    advice: "Pass a message with -m.",
  },
  { re: /^npm\s+init\s*$/i, advice: "Use npm init -y." },
  { re: /^(python3?|node|irb|ruby|php\s+-a|lua)\s*$/i, advice: "Pass a script or -c/-e code." },
  { re: /^ssh\s+\S+\s*$/i, advice: "Pass the remote command as an argument." },
];

/** Returns advice when a plain command would wait for terminal input, else undefined. */
export function interactiveAdvice(command: string | string[]): string | undefined {
  if (typeof command !== "string") return undefined;
  const line = command.trim();
  // Only judge a single simple command; chains and pipes are left alone.
  if (/[|;&\n<>`$()]/.test(line)) return undefined;
  for (const p of INTERACTIVE_PATTERNS) if (p.re.test(line)) return p.advice;
  return undefined;
}

function formatDuration(ms: number): string {
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

/** Text the model reads: a one-line header, then stdout and stderr. */
export function renderShell(data: ShellOutput): { modelText: string; summary: string } {
  if (data.jobId) {
    const text =
      `started in background as ${data.jobId} | ${data.sandboxed ? "sandboxed" : "unsandboxed"}\n${data.hint ?? ""}`.trim();
    return { modelText: text, summary: `started ${data.jobId} in background` };
  }
  const status = data.timedOut
    ? "timed out"
    : data.exitCode === null
      ? `stopped${data.signal ? ` (${data.signal})` : ""}`
      : `exit ${data.exitCode}`;
  const parts = [
    status,
    formatDuration(data.durationMs),
    data.sandboxed ? "sandboxed" : "unsandboxed",
  ];
  if (data.truncated) parts.push("output truncated");
  if (data.cwd) parts.push(`cwd ${data.cwd}`);
  const header = parts.join(" | ");
  const out = data.stdout.replace(/\s+$/, "");
  const err = data.stderr.replace(/\s+$/, "");
  const body: string[] = [];
  if (out) body.push(out);
  if (err) body.push(`[stderr]\n${err}`);
  if (!out && !err) body.push(data.exitCode === 0 ? "(no output)" : "(no output)");
  if (data.hint) body.push(`[${data.hint}]`);
  return { modelText: `${header}\n${body.join("\n")}`, summary: header };
}

export const shellContract: ToolContract<ShellInput, ShellOutput> = defineToolContract({
  name: "shell",
  description: `Runs a command in ${SHELL_LABEL} inside the workspace. Output capped at 30 KB. Times out after 120s unless timeoutMs is set; use background: true for dev servers and watchers. Always pass a short description.`,
  inputSchema: shellInputSchema,
  outputSchema: shellOutputSchema,
  risk: "R2", // Base risk; dynamically elevated to R3 by riskOf()
  concurrencySafe: false,
  riskOf: (input: ShellInput, ctx) =>
    activeClassifier({
      command: input.command,
      env: input.env,
      cwd: input.cwd,
      workspaceRoot: ctx?.workspaceRoot,
    }),
  render: (data) => renderShell(data),
});

export interface ExecuteShellOptions {
  sandboxed?: boolean | undefined;
  sandboxProvider?: SandboxProvider | undefined;
  /** Refuse to run when the sandbox cannot start (sandbox.enabled="on"). */
  requireSandbox?: boolean | undefined;
  sandboxNetwork?: "off" | "allowlist" | "on" | undefined;
  envPassthrough?: string[] | undefined;
  /** Cap on captured stdout/stderr bytes (settings.shell.maxOutputBytes). */
  maxOutputBytes?: number | undefined;
  /** settings.shell.windowsShell: pwsh (default), powershell, cmd or gitbash. Ignored off Windows. */
  windowsShell?: string | undefined;
  signal?: AbortSignal | undefined;
  /** Live output callback (decoded, redacted chunks), e.g. for a streaming tool card. */
  onOutput?: ((stream: "stdout" | "stderr", text: string) => void) | undefined;
  /** Job table for background commands (default: the process-wide table). */
  jobs?: ShellJobs | undefined;
  /** Session id: the shell keeps its directory per session, and job notices are queued per session. */
  sessionId?: string | undefined;
  /** Directory store (default: process-wide). */
  cwdStore?: ShellCwdStore | undefined;
}

function toOutput(runRes: ProcessRunResult, hint?: string): ShellOutput {
  return {
    exitCode: runRes.exitCode,
    signal: runRes.signal,
    timedOut: runRes.timedOut,
    stdout: runRes.stdout,
    stderr: runRes.stderr,
    truncated: runRes.truncated,
    durationMs: runRes.durationMs,
    sandboxed: runRes.sandboxed,
    hint,
  };
}

/** Commands that normally never exit on their own: dev servers and watchers. */
const SERVER_LIKE =
  /(\b(npm|pnpm|yarn|bun)\s+(run\s+)?(dev|serve|start|watch)\b|--watch\b|\bnext\s+dev\b|\bvite(\s+dev|\s+serve)?\s*$|\bnodemon\b|\bwebpack(-dev-server|\s+serve)\b|\bhttp-server\b|http\.server\b|\buvicorn\b|\bflask\s+run\b|\brails\s+s(erver)?\b|\bphp\s+-S\b|\bjekyll\s+serve\b|\bng\s+serve\b)/i;

/** True when a command looks like a server or watcher. */
export function looksLikeServer(command: string | string[]): boolean {
  const text = Array.isArray(command) ? command.join(" ") : command;
  return SERVER_LIKE.test(text);
}

/** How long a server-like command is watched before it moves to the background. */
const SERVER_SETTLE_MS = 20_000;

/** Last lines of output handed back when a command moves to the background. */
const BACKGROUND_TAIL_LINES = 20;

export async function executeShell(
  input: ShellInput,
  workspaceRoot: string,
  options?: ExecuteShellOptions,
): Promise<ToolExecutionResult<ShellOutput>> {
  const advice = interactiveAdvice(input.command);
  if (advice) {
    return {
      ok: false,
      error: `INTERACTIVE_COMMAND: this command waits for terminal input and cannot run here. ${advice}`,
      code: "INTERACTIVE_COMMAND",
    };
  }

  // The shell keeps its directory between calls of a session (a `cd` that succeeded). An
  // explicit cwd on the call opts out: it is used as given and the session directory is
  // left alone.
  const sessionId = options?.sessionId;
  const store = options?.cwdStore ?? defaultShellCwd;
  let carried = !input.cwd && sessionId ? store.get(sessionId, workspaceRoot) : "";
  if (carried) {
    const root = canonicalWorkspaceRoot(workspaceRoot);
    if (jailedRelDir(path.resolve(root, carried), workspaceRoot) === undefined) {
      if (sessionId) store.clear(sessionId, workspaceRoot);
      carried = "";
    }
  }
  const effectiveCwd = input.cwd ?? (carried || undefined);

  const baseRun = {
    command: input.command,
    cwd: effectiveCwd,
    workspaceRoot,
    env: input.env,
    envPassthrough: options?.envPassthrough,
    maxOutputBytes: options?.maxOutputBytes,
    windowsShell: options?.windowsShell,
    sandboxed: options?.sandboxed ?? false,
    sandboxProvider: options?.sandboxProvider,
    requireSandbox: options?.requireSandbox,
    sandboxNetwork: options?.sandboxNetwork,
  };

  /** Records the directory a successful command left the shell in; returns the cwd to show. */
  const settleCwd = (runRes: ProcessRunResult): string | undefined => {
    const root = canonicalWorkspaceRoot(workspaceRoot);
    const start = path.resolve(root, effectiveCwd ?? ".");
    let abs = start;
    if (
      typeof input.command === "string" &&
      runRes.ok &&
      !runRes.timedOut &&
      runRes.exitCode === 0
    ) {
      const after = cwdAfterCommand(input.command, start);
      if (after && jailedRelDir(after, workspaceRoot) !== undefined) {
        abs = after;
        if (!input.cwd && sessionId) {
          store.set(sessionId, workspaceRoot, jailedRelDir(after, workspaceRoot) ?? "");
        }
      }
    }
    const rel = path.relative(root, abs).replace(/\\/g, "/");
    return rel === "" ? undefined : rel;
  };

  const jobs = options?.jobs ?? defaultShellJobs;
  const label = Array.isArray(input.command) ? input.command.join(" ") : input.command;
  const runJob =
    (timeoutMs: number): JobRunner =>
    (signal, onOutput) =>
      runProcess({ ...baseRun, timeoutMs, signal, onOutput });

  if (input.background === true) {
    const started = jobs.start(label, runJob(input.timeoutMs ?? 1_800_000), { sessionId });
    if (!started.ok) return { ok: false, error: started.error, code: "TOO_MANY_JOBS" };
    return {
      ok: true,
      data: {
        exitCode: null,
        signal: null,
        timedOut: false,
        stdout: "",
        stderr: "",
        truncated: false,
        durationMs: 0,
        sandboxed: options?.sandboxed ?? false,
        jobId: started.job.id,
        hint: `Use shell_status ${started.job.id} to check on it, shell_output to read more, shell_kill to stop it. You will get a note when it ends; you do not need to poll.`,
      },
    };
  }

  // Auto-background: run as a job, and when it is still going after the wait, leave it
  // running instead of killing it at the timeout.
  const autoWaitMs =
    input.background === "auto"
      ? (input.timeoutMs ?? 120_000)
      : input.background === undefined && looksLikeServer(input.command)
        ? Math.min(input.timeoutMs ?? 120_000, SERVER_SETTLE_MS)
        : undefined;
  if (autoWaitMs !== undefined) {
    const started = jobs.start(label, runJob(1_800_000), {
      sessionId,
      notify: false,
      onOutput: options?.onOutput,
    });
    if (!started.ok) return { ok: false, error: started.error, code: "TOO_MANY_JOBS" };
    const id = started.job.id;
    const onAbort = () => void jobs.kill(id);
    options?.signal?.addEventListener("abort", onAbort, { once: true });
    let waited: Awaited<ReturnType<ShellJobs["waitFor"]>>;
    try {
      waited = await jobs.waitFor(id, autoWaitMs);
    } finally {
      options?.signal?.removeEventListener("abort", onAbort);
    }
    if (!waited.ended) {
      jobs.markBackground(id);
      const secs = Math.round(autoWaitMs / 1000);
      return {
        ok: true,
        data: {
          exitCode: null,
          signal: null,
          timedOut: false,
          stdout: jobs.tail(id, BACKGROUND_TAIL_LINES),
          stderr: "",
          truncated: false,
          durationMs: autoWaitMs,
          sandboxed: options?.sandboxed ?? false,
          jobId: id,
          hint: `Still running after ${secs}s, so it was moved to the background as ${id} (output above is the last lines). Use shell_status ${id} or shell_output, shell_kill to stop it. You will get a note when it ends.`,
        },
      };
    }
    const res = waited.result;
    if (!res) return { ok: false, error: "Process execution failed", code: "PROCESS_FAILED" };
    if (!res.ok && !res.timedOut) {
      return {
        ok: false,
        error: res.error || res.stderr || "Process execution failed",
        code: res.code || "PROCESS_FAILED",
      };
    }
    return { ok: true, data: { ...toOutput(res, res.hint), cwd: settleCwd(res) } };
  }

  // Inactivity timeout: abort the run when nothing is printed for a while.
  const controller = new AbortController();
  const onOuterAbort = () => controller.abort();
  options?.signal?.addEventListener("abort", onOuterAbort, { once: true });
  if (options?.signal?.aborted) controller.abort();
  let inactive = false;
  let idleTimer: NodeJS.Timeout | undefined;
  const armIdle = () => {
    if (!input.inactivityTimeoutMs) return;
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      inactive = true;
      controller.abort();
    }, input.inactivityTimeoutMs);
    idleTimer.unref?.();
  };
  armIdle();

  let runRes: ProcessRunResult;
  try {
    runRes = await runProcess({
      ...baseRun,
      timeoutMs: input.timeoutMs,
      signal: controller.signal,
      onOutput: (stream, text) => {
        armIdle();
        options?.onOutput?.(stream, text);
      },
    });
  } finally {
    if (idleTimer) clearTimeout(idleTimer);
    options?.signal?.removeEventListener("abort", onOuterAbort);
  }

  if (inactive) {
    const secs = Math.round((input.inactivityTimeoutMs ?? 0) / 1000);
    return {
      ok: true,
      data: toOutput(
        { ...runRes, timedOut: true },
        `No output for ${secs}s, so the command was stopped. It may be waiting for input; use non-interactive flags`,
      ),
    };
  }

  if (runRes.timedOut) {
    // A timeout is a result, not a tool failure: hand the model the partial output so it
    // can see how far the command got.
    const timeoutMessage = (runRes.error ?? "Command timed out").replace(
      /^COMMAND_TIMEOUT:\s*/,
      "",
    );
    return {
      ok: true,
      data: toOutput(
        { ...runRes, exitCode: null },
        runRes.hint ? `${timeoutMessage}. ${runRes.hint}` : timeoutMessage,
      ),
    };
  }

  if (!runRes.ok) {
    return {
      ok: false,
      error: runRes.error || runRes.stderr || "Process execution failed",
      code: runRes.code || "PROCESS_FAILED",
    };
  }

  return { ok: true, data: { ...toOutput(runRes, runRes.hint), cwd: settleCwd(runRes) } };
}
