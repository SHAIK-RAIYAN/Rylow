import { runAgent, type ToolApprovalPrompt, type ToolApprovalResponse } from "@rylow/core";
import type { AcpSessionPromptResult, AcpTurnContext, AcpTurnRunner } from "@rylow/integrations";
import type { RylowEvent } from "@rylow/protocol";
import { redactSecrets } from "@rylow/sandbox";
import { createRuntime, type Runtime } from "../runtime/bootstrap.js";

type RunOutcome = Awaited<ReturnType<typeof runAgent>>;

export interface AcpRunnerDeps {
  createRuntime: typeof createRuntime;
  runAgent: typeof runAgent;
}

const REAL_DEPS: AcpRunnerDeps = { createRuntime, runAgent };

function stopReasonOf(status: RunOutcome["status"]): AcpSessionPromptResult["stopReason"] {
  if (status === "cancelled") return "cancelled";
  if (status === "budget_exceeded") return "max_tokens";
  if (status === "policy_denied") return "refusal";
  return "end_turn";
}

/**
 * Turn runner for `rylow acp`: runs each prompt through the real agent loop.
 * One runtime (and session) lives per ACP session, so later prompts keep the conversation.
 * Approvals go to the editor through session/request_permission.
 */
export function createAcpTurnRunner(deps: AcpRunnerDeps = REAL_DEPS): {
  run: AcpTurnRunner;
  dispose: () => Promise<void>;
} {
  const runtimes = new Map<string, Promise<Runtime>>();

  const runtimeFor = (ctx: AcpTurnContext): Promise<Runtime> => {
    let rt = runtimes.get(ctx.sessionId);
    if (!rt) {
      rt = deps.createRuntime({ cwd: ctx.cwd, flags: { mode: ctx.mode }, requireModel: true });
      // A failed start must not stay cached.
      rt.catch(() => runtimes.delete(ctx.sessionId));
      runtimes.set(ctx.sessionId, rt);
    }
    return rt;
  };

  const run: AcpTurnRunner = async (prompt, ctx) => {
    const runtime = await runtimeFor(ctx);
    const { workspaceRoot, model, mode, session, toolRegistry, modelClient } = runtime;
    runtime.setAgentSource({ rules: () => [] });

    const onEvent = (event: RylowEvent) => {
      switch (event.type) {
        case "assistant.delta":
          ctx.emitUpdate({
            updateType: "agent_message_delta",
            delta: { text: redactSecrets(event.data.textDelta) },
          });
          break;
        case "reasoning.delta":
          ctx.emitUpdate({
            updateType: "reasoning_delta",
            delta: { text: redactSecrets(event.data.reasoningDelta) },
          });
          break;
        case "tool.started":
          ctx.emitUpdate({
            updateType: "tool_call_started",
            toolCall: { id: event.data.callId, name: event.data.name, input: event.data.args },
          });
          break;
        case "tool.completed":
          ctx.emitUpdate({
            updateType: event.data.ok ? "tool_call_completed" : "tool_call_failed",
            toolCall: {
              id: event.data.callId,
              name: event.data.name,
              ...(event.data.ok ? {} : { error: "Tool reported an error" }),
            },
          });
          break;
        case "tool.failed":
          ctx.emitUpdate({
            updateType: "tool_call_failed",
            toolCall: {
              id: event.data.callId,
              name: event.data.name,
              error: redactSecrets(event.data.error),
            },
          });
          break;
        default:
          break;
      }
    };

    const onApprovalRequest = async (p: ToolApprovalPrompt): Promise<ToolApprovalResponse> => {
      // Optional checks the loop runs itself are skipped rather than asked about.
      if (p.verification) return { decision: "deny", reason: "Checks are skipped over ACP" };
      try {
        const res = await ctx.requestPermission({
          toolCall: { id: p.callId, name: p.name, input: p.args, risk: p.risk },
          options: ["approve_once", "approve_session", "reject"],
        });
        if (res.outcome === "approved") {
          return { decision: res.grantScope === "session" ? "approve_session" : "approve_once" };
        }
        return { decision: "deny", reason: "Rejected in the editor" };
      } catch {
        // Editor gone or cancelled: never approve by default.
        return { decision: "deny", reason: "No answer from the editor" };
      }
    };

    const outcome = await deps.runAgent(
      {
        prompt,
        projectRoot: workspaceRoot,
        session,
        model,
        modelInfo: runtime.modelInfo,
        effort: runtime.effort,
        mode: ctx.mode ?? mode,
        systemPrompt: runtime.systemPrompt,
        maxTurns: runtime.settings.budget.maxTurns,
        maxCostUsd: runtime.settings.budget.maxCostUsd,
        isTrusted: runtime.trusted,
        sandbox: runtime.sandboxContext,
        allowYolo: runtime.settings.permissions.allowYolo,
        signal: ctx.signal,
        onEvent,
        onApprovalRequest,
      },
      {
        modelClient,
        toolRegistry,
        sessionStore: session,
        checkpointManager: runtime.checkpoints,
        orchestrator: runtime.orchestrator,
        ...runtime.contextDeps(),
      },
    );
    return { stopReason: stopReasonOf(outcome.status) };
  };

  const dispose = async (): Promise<void> => {
    const all = [...runtimes.values()];
    runtimes.clear();
    await Promise.all(all.map((p) => p.then((r) => r.dispose()).catch(() => {})));
  };

  return { run, dispose };
}
