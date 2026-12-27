import process from "node:process";
import {
  classifyPromptIntent,
  runAgent,
  type ToolApprovalPrompt,
  type ToolApprovalResponse,
} from "@rylow/core";
import {
  generateEventId,
  isPerfDebugEnabled,
  isRylowError,
  PerfTrace,
  type RunResultEvent,
  type RylowEvent,
} from "@rylow/protocol";
import { redactSecrets } from "@rylow/sandbox";
import { createRuntime, type Runtime } from "../runtime/bootstrap.js";
import type { HeadlessRunOptions, HeadlessRunResult, HeadlessStatus } from "./types.js";

/**
 * Executes an autonomous coding agent task headlessly to completion.
 * Emits raw final answer or NDJSON stream, with strict exit codes 0-6 / 130.
 */
export async function runHeadless(options: HeadlessRunOptions): Promise<HeadlessRunResult> {
  const stdout = options.io?.stdout ?? process.stdout;
  const stderr = options.io?.stderr ?? process.stderr;

  // 1. Argument validation
  if (!options.prompt?.trim()) {
    stderr.write(
      'Error: missing required prompt for headless run.\nUsage: rylow run "<prompt>" [--json] [--yes]\n',
    );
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
  // This run passes no policy rules to the loop, so subagents get none either.
  runtime.setAgentSource({ rules: () => [] });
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

  const onEvent = (event: RylowEvent) => {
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
        return {
          decision: "deny",
          reason: approvalBlockReason,
        };
      }

      if (prompt.risk === "R3") {
        approvalBlocked = true;
        approvalBlockReason = `POLICY_DENIED: Dangerous R3 tool '${prompt.name}' requires explicit manual confirmation`;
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
      if (options.sessionDir) {
        try {
          const { readBackgroundMeta, writeBackgroundMeta } = await import("@rylow/core");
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
        maxCostUsd: runtime.settings.budget.maxCostUsd,
        isTrusted: runtime.trusted,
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
      return { exitCode: 2, status: "error", summary: err.userMessage, turns: 0, eventsEmitted };
    }
    // Anything else is a failed run, not a crash: one concise redacted line, exit code 1.
    const { describeFatal } = await import("../fatal.js");
    const summary = await describeFatal(err);
    stderr.write(`Error: ${summary}\n`);
    if (process.env.RYLOW_DEBUG === "1" && err instanceof Error && err.stack) {
      const { redactSecrets } = await import("@rylow/sandbox");
      stderr.write(`${redactSecrets(err.stack)}\n`);
    }
    if (isJson) {
      const failed: RunResultEvent = {
        v: 1,
        id: generateEventId(),
        ts: new Date().toISOString(),
        session: sessionId,
        agent: "main",
        type: "run.result",
        data: {
          status: "error",
          exitCode: 1,
          summary,
          totalUsage: {
            inputTokens: totalInputTokens,
            outputTokens: totalOutputTokens,
            costUsd: totalCostUsd,
          },
        },
      };
      stdout.write(`${JSON.stringify(failed)}\n`);
    }
    return { exitCode: 1, status: "error", summary, turns: 0, eventsEmitted };
  } finally {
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
    exitCode = 130;
    status = "cancelled";
  } else if (outcome.status === "policy_denied") {
    exitCode = 6;
    status = "blocked";
  } else {
    exitCode = 1;
    status = "error";
  }

  const rawSummary = approvalBlocked
    ? approvalBlockReason
    : (outcome.finalAnswer ??
      (exitCode === 0 ? "Task completed." : lastErrorMsg || "Task failed."));
  // A failure message can echo provider errors, so it never carries a secret out.
  const finalSummary = exitCode === 0 ? rawSummary : redactSecrets(rawSummary);

  // 14. In --json mode: emit final run.result line
  if (isJson) {
    const runResultEvent: RunResultEvent = {
      v: 1,
      id: generateEventId(),
      ts: new Date().toISOString(),
      session: sessionId,
      agent: "main",
      type: "run.result",
      data: {
        status: status === "waiting_approval" ? "needs_input" : status,
        exitCode,
        summary: finalSummary,
        totalUsage: {
          inputTokens: totalInputTokens,
          outputTokens: totalOutputTokens,
          costUsd: totalCostUsd,
        },
      },
    };
    stdout.write(`${JSON.stringify(runResultEvent)}\n`);
    eventsEmitted++;
  } else {
    // In plain text mode: write final answer to stdout, errors to stderr
    if (exitCode === 0) {
      stdout.write(`${finalSummary}\n`);
    } else {
      stderr.write(`${finalSummary}\n`);
    }
  }

  if (options.isBackground && options.sessionDir) {
    try {
      const { readBackgroundMeta, writeBackgroundMeta } = await import("@rylow/core");
      const currentMeta = await readBackgroundMeta(options.sessionDir);
      if (currentMeta) {
        await writeBackgroundMeta(options.sessionDir, {
          ...currentMeta,
          endedAt: new Date().toISOString(),
          status:
            status === "waiting_approval"
              ? "waiting_approval"
              : exitCode === 0
                ? "completed"
                : "error",
          exitCode,
        });
      }
    } catch {
      // ignore
    }
  }

  return {
    exitCode,
    status,
    summary: finalSummary,
    turns: outcome.turns,
    eventsEmitted,
  };
}
