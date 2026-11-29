import process from "node:process";
import { runAgent, type ToolApprovalPrompt, type ToolApprovalResponse } from "@rylow/core";
import { generateEventId, type RunResultEvent, type RylowEvent } from "@rylow/protocol";
import { createRuntime } from "../runtime/bootstrap.js";
import type { HeadlessRunOptions, HeadlessRunResult, HeadlessStatus } from "./types.js";

/**
 * Executes an autonomous coding agent task headlessly to completion.
 * Emits raw final answer or NDJSON stream, with strict exit codes 0-6 / 130.
 */
export async function runHeadless(options: HeadlessRunOptions): Promise<HeadlessRunResult> {
  const stdout = options.io?.stdout ?? process.stdout;
  const stderr = options.io?.stderr ?? process.stderr;
  const isJson = Boolean(options.json);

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

  let runtime: Awaited<ReturnType<typeof createRuntime>>;
  try {
    runtime = await createRuntime({
      cwd: options.workspaceRoot ?? process.cwd(),
      env: options.io?.env,
      flags: {
        model: options.model,
        mode: options.mode,
        effort: options.effort,
        apiKey: options.apiKey,
      },
      modelClient: options.modelClient,
      toolRegistry: options.toolRegistry,
      session: options.sessionStore,
      checkpoints: options.checkpointManager,
    });
  } catch (err) {
    const msg = (err as Error).message;
    stderr.write(`Error: ${msg}\n`);
    return {
      exitCode: 2,
      status: "error",
      summary: msg,
      turns: 0,
      eventsEmitted: 0,
    };
  }

  try {
    for (const warning of runtime.settingsWarnings) {
      stderr.write(`Warning: ${warning}\n`);
    }

    if ((options.io?.env ?? process.env).RYLOW_DEBUG_PROMPT === "1") {
      stderr.write(`${runtime.systemPrompt}\n`);
      return {
        exitCode: 0,
        status: "success",
        summary: "Printed system prompt via RYLOW_DEBUG_PROMPT=1",
        turns: 0,
        eventsEmitted: 0,
      };
    }

    if (!runtime.model && !options.modelClient) {
      const noModelMsg =
        'No model configured. Run "rylow" to set up, or pass --model provider/model.';
      if (isJson) {
        const runResultEvent: RunResultEvent = {
          v: 1,
          id: generateEventId(),
          ts: new Date().toISOString(),
          session: runtime.session.getState().meta.id,
          agent: "main",
          type: "run.result",
          data: {
            status: "error",
            exitCode: 2,
            summary: noModelMsg,
            totalUsage: {
              inputTokens: 0,
              outputTokens: 0,
              costUsd: 0,
            },
          },
        };
        stdout.write(`${JSON.stringify(runResultEvent)}\n`);
      } else {
        stderr.write(`${noModelMsg}\n`);
      }
      return {
        exitCode: 2,
        status: "error",
        summary: noModelMsg,
        turns: 0,
        eventsEmitted: isJson ? 1 : 0,
      };
    }

    const {
      workspaceRoot,
      session,
      checkpoints: checkpointManager,
      toolRegistry,
      modelClient,
      mode,
      modelInfo,
      effort,
      systemPrompt,
    } = runtime;
    const model = runtime.model || session.getState().model.main || "mock/scripted";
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
        if (event.type === "assistant.delta") {
          if (options.streamDeltas) {
            stdout.write(`${JSON.stringify(event)}\n`);
          }
        } else {
          stdout.write(`${JSON.stringify(event)}\n`);
        }
      }
    };

    const onApprovalRequest = async (prompt: ToolApprovalPrompt): Promise<ToolApprovalResponse> => {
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
      approvalBlockReason = `NEEDS_INPUT: Tool '${prompt.name}' (${prompt.risk}) requires approval (re-run with --yes to auto-approve)`;
      return {
        decision: "deny",
        reason: approvalBlockReason,
      };
    };

    const outcome = await runAgent(
      {
        prompt: options.prompt,
        projectRoot: workspaceRoot,
        session,
        model,
        modelInfo,
        effort,
        systemPrompt,
        mode,
        maxTurns: options.maxTurns ?? runtime.settings.agent?.maxTurns ?? 200,
        maxCostUsd: options.maxCostUsd ?? runtime.settings.agent?.maxCostUsd,
        isTrusted: runtime.isTrusted,
        onEvent,
        onApprovalRequest,
      },
      {
        modelClient,
        toolRegistry,
        sessionStore: session,
        checkpointManager,
      },
    );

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
    } else if (outcome.status === "budget_exceeded") {
      exitCode = 5;
      status = "budget_exceeded";
    } else if (outcome.status === "cancelled") {
      exitCode = 130;
      status = "cancelled";
    } else if (outcome.status === "policy_denied") {
      exitCode = 6;
      status = "blocked";
    } else if (outcome.status === "needs_input") {
      exitCode = outcome.exitCode ?? 0;
      status = "needs_input";
    } else {
      exitCode = 1;
      status = "error";
    }

    const finalSummary = approvalBlocked
      ? approvalBlockReason
      : (outcome.finalAnswer ??
        (exitCode === 0 ? "Task completed." : lastErrorMsg || "Task failed."));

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
  } finally {
    await runtime.dispose();
  }
}
