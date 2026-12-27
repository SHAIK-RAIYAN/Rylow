import {
  defineToolContract,
  type RiskLevel,
  type ToolContract,
  type ToolExecutionResult,
} from "@rylow/protocol";
import {
  type ClassifierOptions,
  classifyCommand,
  getShellInfo,
  type ProcessRunResult,
  runProcess,
  type SandboxProvider,
} from "@rylow/sandbox";
import { z } from "zod";
import { defaultShellJobs, type ShellJobs } from "./jobs.js";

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
    .boolean()
    .optional()
    .describe(
      "Start the command and return at once with a job id (dev servers, watchers). Read it with shell_status or shell_output, stop it with shell_kill.",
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
  signal?: AbortSignal | undefined;
  /** Live output callback (decoded, redacted chunks), e.g. for a streaming tool card. */
  onOutput?: ((stream: "stdout" | "stderr", text: string) => void) | undefined;
  /** Job table for background commands (default: the process-wide table). */
  jobs?: ShellJobs | undefined;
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

  const baseRun = {
    command: input.command,
    cwd: input.cwd,
    workspaceRoot,
    env: input.env,
    envPassthrough: options?.envPassthrough,
    sandboxed: options?.sandboxed ?? false,
    sandboxProvider: options?.sandboxProvider,
    requireSandbox: options?.requireSandbox,
    sandboxNetwork: options?.sandboxNetwork,
  };

  if (input.background) {
    const jobs = options?.jobs ?? defaultShellJobs;
    const label = Array.isArray(input.command) ? input.command.join(" ") : input.command;
    const started = jobs.start(label, (signal, onOutput) =>
      runProcess({
        ...baseRun,
        timeoutMs: input.timeoutMs ?? 1_800_000,
        signal,
        onOutput,
      }),
    );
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
        hint: `Use shell_status ${started.job.id} to check on it, shell_output to read more, shell_kill to stop it. You do not need to poll.`,
      },
    };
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

  return { ok: true, data: toOutput(runRes, runRes.hint) };
}
