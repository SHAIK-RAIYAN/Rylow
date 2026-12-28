import process from "node:process";
import {
  classifyPromptIntent,
  createToolHooks,
  readBackgroundMeta,
  runAgent,
  type ToolApprovalPrompt,
  type ToolApprovalResponse,
  writeBackgroundMeta,
} from "@rylow/core";
import {
  generateEventId,
  generateSessionId,
  isPerfDebugEnabled,
  isRylowError,
  PerfTrace,
  type RunResultEvent,
  type RylowEvent,
} from "@rylow/protocol";
import { redactSecrets } from "@rylow/sandbox";
import { defaultShellJobs } from "@rylow/tools";
import { createRuntime, type Runtime } from "../runtime/bootstrap.js";
import type { HeadlessRunOptions, HeadlessRunResult, HeadlessStatus } from "./types.js";

/** Redacts every string inside a JSON-like value (events leave the process as NDJSON). */
function redactDeep(value: unknown): unknown {
  if (typeof value === "string") return redactSecrets(value);
  if (Array.isArray(value)) return value.map(redactDeep);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = redactDeep(v);
    return out;
  }
  return value;
}

interface Usage {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

/** The final `run.result` line of a --json run. Every --json run ends with exactly one. */
function resultLine(
  sessionId: string,
  status: RunResultEvent["data"]["status"],
  exitCode: number,
  summary: string,
  usage: Usage,
): string {
  const event: RunResultEvent = {
    v: 1,
    id: generateEventId(),
    ts: new Date().toISOString(),
    // A run that failed before it had a session still needs a valid id in its last line.
    session: sessionId || generateSessionId(),
    agent: "main",
    type: "run.result",
    data: { status, exitCode, summary: redactSecrets(summary), totalUsage: { ...usage } },
  };
  return `${JSON.stringify(event)}\n`;
}

const ZERO_USAGE: Usage = { inputTokens: 0, outputTokens: 0, costUsd: 0 };

/**
 * Executes an autonomous coding agent task headlessly to completion.
 * Emits raw final answer or NDJSON stream, with strict exit codes:
 * 0 success, 1 error, 2 usage/config, 3 needs input, 4 stuck loop,
 * 5 budget or time limit, 6 policy denied, 130 cancelled (Ctrl+C, SIGTERM).
 * With --json the last stdout line is always one `run.result` event.
 */
export async function runHeadless(options: HeadlessRunOptions): Promise<HeadlessRunResult> {
  const stdout = options.io?.stdout ?? process.stdout;
  const stderr = options.io?.stderr ?? process.stderr;

  // 1. Argument validation
  if (!options.prompt?.trim()) {
    stderr.write(
      'Error: missing required prompt for headless run.\nUsage: rylow run "<prompt>" [--json] [--yes]\n',
    );
    if (options.json) {
      stdout.write(resultLine("", "error", 2, "Missing prompt argument", ZERO_USAGE));
    }
    return {
      exitCode: 2,
      status: "error",
      summary: "Missing prompt argument",
      turns: 0,
      eventsEmitted: 0,
    };
  }

  const debugPrompt = process.env.RYLOW_DEBUG_PROMPT === "1";
  const perf = new PerfTrace(isPerfDebugEnabled(options.io?.env ?? process.env));
  const intentRes = classifyPromptIntent(options.prompt);
  let runtime: Runtime;
  try {
    runtime = await createRuntime({
      cwd: options.workspaceRoot ?? process.cwd(),
      ...(options.io?.env ? { env: options.io.env } : {}),
      flags: { model: options.model, mode: options.mode, effort: options.effort },
      // RYLOW_DEBUG_PROMPT=1 only prints the prompt, so it needs no model.
      requireModel: !debugPrompt,
      modelClient: options.modelClient,
      toolRegistry: options.toolRegistry,
      session: options.sessionStore,
      checkpoints: options.checkpointManager,
      perf,
      skipMcpStartup: intentRes.intent === "greeting",
    });
  } catch (err) {
    const message = isRylowError(err) ? err.userMessage : (err as Error).message;
    stderr.write(`Error: ${message}
`);
    if (options.json) stdout.write(resultLine("", "error", 2, message, ZERO_USAGE));
    return { exitCode: 2, status: "error", summary: message, turns: 0, eventsEmitted: 0 };
  }

  for (const warning of runtime.settingsWarnings) {
    stderr.write(`Warning: ${warning}\n`);
  }

  if (debugPrompt) {
    stderr.write(runtime.systemPrompt);
    await runtime.dispose();
    return { exitCode: 0, status: "success", summary: "", turns: 0, eventsEmitted: 0 };
  }

  const { workspaceRoot, model, mode, session, toolRegistry, modelClient } = runtime;
  // Saved allow/deny rules apply to this run and to its subagents.
  const policyRules = runtime.settings.permissions.rules ?? [];
  runtime.setAgentSource({ rules: () => policyRules });
  const checkpointManager = runtime.checkpoints;
  const isJson = Boolean(options.json);
  const sessionId = session.getState().meta.id;

  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCostUsd = 0;
  let eventsEmitted = 0;
  let approvalBlocked = false;
  let approvalBlockReason = "";
  let lastErrorMsg = "";

  // One controller ends the run: signals, the time limit and a blocked approval all abort it.
  const abort = new AbortController();
  let stopReason: "signal" | "timeout" | "approval" | "external" | undefined;
  const stop = (reason: NonNullable<typeof stopReason>) => {
    stopReason ??= reason;
    abort.abort();
  };
  const onExternalAbort = () => stop("external");
  if (options.signal?.aborted) stop("external");
  else options.signal?.addEventListener("abort", onExternalAbort, { once: true });
  let signalsSeen = 0;
  const onSignal = () => {
    signalsSeen++;
    // A second Ctrl+C means "now": skip the clean shutdown.
    if (signalsSeen > 1) process.exit(130);
    stop("signal");
  };
  if (options.handleSignals) {
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
  }
  const timeoutSec =
    options.timeoutSec ?? (options.isBackground ? runtime.settings.agents.backgroundTimeoutSec : 0);
  const timer = timeoutSec > 0 ? setTimeout(() => stop("timeout"), timeoutSec * 1000) : undefined;
  timer?.unref?.();
  const cleanup = () => {
    if (timer) clearTimeout(timer);
    options.signal?.removeEventListener("abort", onExternalAbort);
    if (options.handleSignals) {
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
    }
  };

  /** Records how a background run ended, so `resume` never calls a failed run completed. */
  const finishBackgroundMeta = async (
    metaStatus: "waiting_approval" | "completed" | "error" | "cancelled",
    code: number,
  ): Promise<void> => {
    if (!options.isBackground || !options.sessionDir) return;
    try {
      const current = await readBackgroundMeta(options.sessionDir);
      if (current) {
        await writeBackgroundMeta(options.sessionDir, {
          ...current,
          endedAt: new Date().toISOString(),
          status: metaStatus,
          exitCode: code,
        });
      }
    } catch {
      // The run already finished; a meta write failure must not change its result.
    }
  };

  const onEvent = (raw: RylowEvent) => {
    // Secrets never leave the process in the event stream.
    const event = (options.json ? redactDeep(raw) : raw) as RylowEvent;
    eventsEmitted++;

    // Track usage metrics
    if (event.type === "usage.recorded") {
      totalInputTokens += event.data.inputTokens ?? 0;
      totalOutputTokens += event.data.outputTokens ?? 0;
      totalCostUsd += event.data.costUsd ?? 0;
    } else if (event.type === "error.raised") {
      lastErrorMsg = event.data.error.userMessage;
    }

    // In NDJSON mode, write line to stdout immediately
    if (isJson) {
      // Live-only events (never persisted): printed only when streaming is asked for.
      if (
        event.type === "assistant.delta" ||
        event.type === "reasoning.delta" ||
        event.type === "reasoning.message"
      ) {
        if (options.streamDeltas) {
          stdout.write(`${JSON.stringify(event)}\n`);
        }
      } else {
        stdout.write(`${JSON.stringify(event)}\n`);
      }
    }
  };

  const onApprovalRequest = async (prompt: ToolApprovalPrompt): Promise<ToolApprovalResponse> => {
    // Verification checks the loop runs after an edit are optional: without
    // --yes they are skipped, which must not turn the run into needs_input.
    if (prompt.verification && !options.yes) {
      return { decision: "deny", reason: "Verification checks need --yes in headless mode" };
    }
    // If --yes flag is present, auto-approve non-dangerous actions within mode rules
    if (options.yes) {
      if (mode === "plan" && prompt.risk !== "R0") {
        approvalBlocked = true;
        approvalBlockReason = `POLICY_DENIED: Cannot execute mutating tool '${prompt.name}' in plan mode`;
        stop("approval");
        return {
          decision: "deny",
          reason: approvalBlockReason,
        };
      }

      if (prompt.risk === "R3") {
        approvalBlocked = true;
        approvalBlockReason = `POLICY_DENIED: Dangerous R3 tool '${prompt.name}' requires explicit manual confirmation`;
        stop("approval");
        return {
          decision: "deny",
          reason: approvalBlockReason,
        };
      }

      return { decision: "approve_once" };
    }

    // Without --yes, headless execution cannot prompt the user interactively
    if (options.isBackground) {
      approvalBlocked = true;
      approvalBlockReason = `WAITING_APPROVAL: Tool '${prompt.name}' (${prompt.risk}) requires user approval. Resume session to approve.`;
      stop("approval");
      if (options.sessionDir) {
        try {
          const meta = await readBackgroundMeta(options.sessionDir);
          if (meta) {
            await writeBackgroundMeta(options.sessionDir, {
              ...meta,
              status: "waiting_approval",
              pendingApproval: {
                name: prompt.name,
                risk: prompt.risk,
                args: prompt.args,
              },
            });
          }
        } catch {
          // ignore
        }
      }
      return {
        decision: "deny",
        reason: approvalBlockReason,
      };
    }

    approvalBlocked = true;
    const untrustedHint =
      runtime.trusted === false
        ? '; this folder is not trusted, so Rylow asks even in auto mode: run "rylow" in it once and choose Trust, or pass --yes'
        : "";
    approvalBlockReason = `NEEDS_INPUT: Tool '${prompt.name}' (${prompt.risk}) requires approval (re-run with --yes to auto-approve${untrustedHint})`;
    stop("approval");
    return {
      decision: "deny",
      reason: approvalBlockReason,
    };
  };

  let outcome: Awaited<ReturnType<typeof runAgent>>;
  try {
    outcome = await runAgent(
      {
        prompt: options.prompt,
        projectRoot: workspaceRoot,
        session,
        model,
        modelInfo: runtime.modelInfo,
        effort: runtime.effort,
        mode,
        systemPrompt: runtime.systemPrompt,
        maxTurns: options.maxTurns ?? runtime.settings.budget.maxTurns,
        maxWallClockMs: runtime.settings.budget.maxMinutes
          ? runtime.settings.budget.maxMinutes * 60_000
          : null,
        maxTokens: runtime.settings.budget.maxTokens,
        maxCostUsd: options.maxCostUsd ?? runtime.settings.budget.maxCostUsd,
        rules: policyRules,
        routing: { fallback: runtime.settings.routing.fallback },
        // Subagents spend from the same budget as this run.
        extraSpend: () => runtime.orchestrator?.getSubagentSpend() ?? { tokens: 0, costUsd: 0 },
        // Background commands that ended on their own are reported to the model.
        pendingUserMessages: () =>
          defaultShellJobs
            .drainNotices(runtime.session.sessionId)
            .map((n) => `[background job] ${n}`),
        signal: abort.signal,
        isTrusted: runtime.trusted,
        toolHooks: createToolHooks({
          settings: runtime.settings.hooks,
          workspaceRoot,
          isTrusted: () => runtime.trusted,
        }),
        sandbox: runtime.sandboxContext,
        allowYolo: runtime.settings.permissions.allowYolo,
        checks: {
          // Verification checks after an edit are opt-in via --yes in headless mode (P04-T06).
          // Do not rely solely on onApprovalRequest rejecting verification, because an active
          // sandbox (e.g. bwrap on Linux) or allow rule auto-allows R2 tools without prompting.
          verifyOnFinish: Boolean(options.yes) && runtime.settings.checks.verifyAfterEdit,
          kinds: runtime.settings.checks.verifyKinds,
          maxFixAttempts: runtime.settings.checks.maxFixAttempts,
        },
        perf,
        greetingFastPath: runtime.settings.loop.greetingFastPath,
        profile: runtime.settings.loop.profile,
        toolConcurrency: runtime.settings.tools.maxConcurrency,
        toolOutputMaxBytes: runtime.settings.tools.maxOutputBytes,
        onEvent,
        onApprovalRequest,
      },
      {
        modelClient,
        toolRegistry,
        sessionStore: session,
        checkpointManager,
        orchestrator: runtime.orchestrator,
        ...runtime.contextDeps(),
      },
    );
  } catch (err) {
    // Configuration problems found by the loop (e.g. a bare model id with no
    // provider) are usage errors, not crashes.
    if (isRylowError(err) && err.class === "config") {
      stderr.write(`Error: ${err.userMessage}\n`);
      await finishBackgroundMeta("error", 2);
      return { exitCode: 2, status: "error", summary: err.userMessage, turns: 0, eventsEmitted };
    }
    // Anything else is a failed run, not a crash: one concise redacted line, exit code 1.
    const { describeFatal } = await import("../fatal.js");
    const summary = await describeFatal(err);
    stderr.write(`Error: ${summary}\n`);
    if (process.env.RYLOW_DEBUG === "1" && err instanceof Error && err.stack) {
      stderr.write(`${redactSecrets(err.stack)}\n`);
    }
    if (isJson) {
      stdout.write(
        resultLine(sessionId, "error", 1, summary, {
          inputTokens: totalInputTokens,
          outputTokens: totalOutputTokens,
          costUsd: totalCostUsd,
        }),
      );
    }
    await finishBackgroundMeta("error", 1);
    return { exitCode: 1, status: "error", summary, turns: 0, eventsEmitted };
  } finally {
    cleanup();
    await runtime.dispose();
    if (perf.enabled) {
      stderr.write(perf.formatReport("headless"));
    }
  }

  // Map exit codes according to CANONICAL_SPEC §4 and AGENT_LOOP §8
  let exitCode = outcome.exitCode;
  let status: HeadlessStatus = "success";

  if (approvalBlocked) {
    if (approvalBlockReason.startsWith("POLICY_DENIED")) {
      exitCode = 6;
      status = "blocked";
    } else {
      exitCode = 3;
      status = options.isBackground ? "waiting_approval" : "needs_input";
    }
  } else if (outcome.status === "done") {
    exitCode = 0;
    status = "success";
  } else if (outcome.status === "blocked_loop") {
    exitCode = 4;
    status = "blocked";
  } else if (outcome.status === "needs_input") {
    // e.g. the turn limit: the user can resume and say "continue".
    exitCode = 3;
    status = "needs_input";
  } else if (outcome.status === "budget_exceeded") {
    exitCode = 5;
    status = "budget_exceeded";
  } else if (outcome.status === "cancelled") {
    // A time limit is a budget stop; Ctrl+C, SIGTERM and host aborts are a cancel.
    exitCode = stopReason === "timeout" ? 5 : 130;
    status = stopReason === "timeout" ? "budget_exceeded" : "cancelled";
  } else if (outcome.status === "policy_denied") {
    exitCode = 6;
    status = "blocked";
  } else {
    exitCode = 1;
    status = "error";
  }

  const rawSummary = approvalBlocked
    ? approvalBlockReason
    : stopReason === "timeout"
      ? `Stopped: time limit of ${timeoutSec}s reached.`
      : (outcome.finalAnswer ??
        (exitCode === 0 ? "Task completed." : lastErrorMsg || "Task failed."));
  // The answer and failure messages can echo provider errors or file contents: never leak a secret.
  const finalSummary = redactSecrets(rawSummary).trim();

  // 14. In --json mode: emit final run.result line
  if (isJson) {
    stdout.write(
      resultLine(
        sessionId,
        status === "waiting_approval" ? "needs_input" : status,
        exitCode,
        finalSummary,
        { inputTokens: totalInputTokens, outputTokens: totalOutputTokens, costUsd: totalCostUsd },
      ),
    );
    eventsEmitted++;
  } else {
    // In plain text mode: write the answer to stdout, errors to stderr. An answer that ends by
    // asking the user something (exit 3) is still the answer, not an error.
    const modelAsked = !approvalBlocked && outcome.askedUser === true;
    if (exitCode === 0 || modelAsked) {
      stdout.write(`${finalSummary}\n`);
    } else {
      stderr.write(`${finalSummary}\n`);
    }
  }

  // `rylow resume` tails a background run until it sees this; a run waiting for input is not over.
  if (options.isBackground && options.sessionStore && status !== "waiting_approval") {
    try {
      await options.sessionStore.append({
        v: 1,
        id: generateEventId(),
        ts: new Date().toISOString(),
        session: sessionId,
        agent: "main",
        type: "session.ended",
        data: {
          reason:
            status === "success"
              ? "done"
              : status === "cancelled"
                ? "cancelled"
                : status === "budget_exceeded"
                  ? "budget_exceeded"
                  : "error",
        },
      });
    } catch {
      // The result is already decided; a log write failure does not change it.
    }
  }

  await finishBackgroundMeta(
    status === "waiting_approval"
      ? "waiting_approval"
      : status === "cancelled"
        ? "cancelled"
        : exitCode === 0
          ? "completed"
          : "error",
    exitCode,
  );

  return {
    exitCode,
    status,
    summary: finalSummary,
    turns: outcome.turns,
    eventsEmitted,
  };
}
