import process from "node:process";
import type { Readable, Writable } from "node:stream";
import type { ModelClient } from "@rylow/ai";
import { runAgent } from "@rylow/core";
import { AcpAgentServer, type AcpTurnRunner } from "@rylow/integrations";
import type { ParsedArgs } from "../args.js";
import type { CliIO } from "../cli.js";
import { createRuntime, type Runtime } from "../runtime/bootstrap.js";

/**
 * Turn runner for ACP: each ACP session owns one runtime (and so one Rylow
 * session), and every `session/prompt` runs the real agent loop on it. Model
 * output and tool activity go back as `session/update`; approvals go to the
 * editor through `session/request_permission`.
 */
export function createAcpTurnRunner(
  io: CliIO,
  flags: { model?: string | undefined; modelClient?: ModelClient | undefined } = {},
): { runner: AcpTurnRunner; dispose: () => Promise<void> } {
  const runtimes = new Map<string, Promise<Runtime>>();

  const runtimeFor = (sessionId: string, cwd: string, mode: string): Promise<Runtime> => {
    let rt = runtimes.get(sessionId);
    if (!rt) {
      rt = createRuntime({
        cwd,
        flags: { model: flags.model, mode },
        requireModel: true,
        modelClient: flags.modelClient,
        ...(io.env ? { env: io.env } : {}),
      });
      runtimes.set(sessionId, rt);
      // A failed start must not be cached: the next prompt tries again.
      rt.catch(() => runtimes.delete(sessionId));
    }
    return rt;
  };

  const runner: AcpTurnRunner = async (prompt, ctx) => {
    const runtime = await runtimeFor(ctx.sessionId, ctx.cwd, ctx.mode);
    const rules = runtime.settings.permissions.rules ?? [];
    runtime.setAgentSource({ rules: () => rules });
    const outcome = await runAgent(
      {
        prompt,
        projectRoot: runtime.workspaceRoot,
        session: runtime.session,
        model: runtime.model,
        modelInfo: runtime.modelInfo,
        effort: runtime.effort,
        mode: ctx.mode,
        systemPrompt: runtime.systemPrompt,
        maxTurns: runtime.settings.budget.maxTurns,
        maxCostUsd: runtime.settings.budget.maxCostUsd,
        rules,
        routing: { fallback: runtime.settings.routing.fallback },
        signal: ctx.signal,
        isTrusted: runtime.trusted,
        sandbox: runtime.sandboxContext,
        allowYolo: false,
        onEvent: (event) => {
          if (event.type === "assistant.delta") {
            ctx.emitUpdate({
              updateType: "agent_message_delta",
              delta: { text: event.data.textDelta },
            });
          } else if (event.type === "reasoning.delta") {
            ctx.emitUpdate({
              updateType: "reasoning_delta",
              delta: { text: event.data.reasoningDelta },
            });
          } else if (event.type === "tool.started") {
            ctx.emitUpdate({
              updateType: "tool_call_started",
              toolCall: { id: event.data.callId, name: event.data.name, input: event.data.args },
            });
          } else if (event.type === "tool.completed") {
            ctx.emitUpdate({
              updateType: event.data.ok ? "tool_call_completed" : "tool_call_failed",
              toolCall: {
                id: event.data.callId,
                name: event.data.name,
                output: event.data.content,
              },
            });
          } else if (event.type === "tool.failed") {
            ctx.emitUpdate({
              updateType: "tool_call_failed",
              toolCall: { id: event.data.callId, name: event.data.name, error: event.data.error },
            });
          }
        },
        onApprovalRequest: async (p) => {
          if (p.verification) return { decision: "deny", reason: "Checks are skipped over ACP" };
          const res = await ctx.requestPermission({
            toolCall: { id: p.callId, name: p.name, input: p.args, risk: p.risk },
            options: ["approve_once", "approve_session", "reject"],
          });
          if (res.outcome === "rejected") return { decision: "deny", reason: "Declined" };
          return { decision: res.grantScope === "session" ? "approve_session" : "approve_once" };
        },
      },
      {
        modelClient: runtime.modelClient,
        toolRegistry: runtime.toolRegistry,
        sessionStore: runtime.session,
        checkpointManager: runtime.checkpoints,
        orchestrator: runtime.orchestrator,
        ...runtime.contextDeps(),
      },
    );
    if (outcome.status === "cancelled") return { stopReason: "cancelled" };
    if (outcome.status === "budget_exceeded") return { stopReason: "max_tokens" };
    if (outcome.status === "policy_denied") return { stopReason: "refusal" };
    return { stopReason: "end_turn" };
  };

  const dispose = async (): Promise<void> => {
    const all = [...runtimes.values()];
    runtimes.clear();
    await Promise.all(all.map((p) => p.then((r) => r.dispose()).catch(() => undefined)));
  };
  return { runner, dispose };
}

/**
 * Runs the Rylow agent in ACP (Agent Client Protocol v1) mode over stdio.
 * Normative reference: docs/blueprint/integrations/ACP_AND_LSP.md Part A
 */
export async function runAcpCommand(args: ParsedArgs, io?: CliIO): Promise<number> {
  const stdin = (io?.stdin ?? process.stdin) as Readable;
  const stdout = (io?.stdout ?? process.stdout) as Writable;

  const { runner, dispose } = createAcpTurnRunner(io ?? {}, {
    model: typeof args.flags.model === "string" ? args.flags.model : undefined,
  });
  const server = new AcpAgentServer(stdin, stdout, { turnRunner: runner });

  return new Promise<number>((resolve) => {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      server.close();
      void dispose().then(() => resolve(0));
    };
    stdin.on("close", finish);
    stdin.on("end", finish);
  });
}
