import {
  type AgentCancelInput,
  type AgentWaitInput,
  agentCancelInputSchema,
  agentWaitInputSchema,
  type DelegateInput,
  defineToolContract,
  delegateInputSchema,
  type SubagentResult,
  type ToolExecutionResult,
} from "@rylow/protocol";
import { z } from "zod";
import type { RegisteredTool, ToolExecutionContext } from "../tools/registry.js";
import type { Orchestrator } from "./orchestrator.js";
import { UNVERIFIED_ADVISORY_HEADER, verifySubagentResult } from "./verifier.js";

export const DELEGATE_DESCRIPTION = [
  "Hand independent subtasks to subagents that run in parallel, each with its own context, a limited tool set and its own budget. The settings cap how many you may start per call and how many run at once (extra ones wait their turn); subagents cannot delegate further.",
  "Delegate when: the subtasks are independent (for example summarize two packages, or search several areas for the same thing), when parallel research would save time, or when edits touch disjoint sets of files. Do not delegate a small task you can finish in a few tool calls yourself.",
  'Set agent to a named agent for its tool set and budget: "explore" (read-only research), "review" (read-only review of diffs), "test" (runs checks), "write" (edits scope.files in a worktree), or a custom one from .rylow/agents. Write each spec as: role ("explore", "review", "implement", ...); task (exact instructions, what to look at, what to return, at least 10 characters); inputs.files (where to start); scope (read-only by default; for a writer set scope.write=true, list the files it may change in scope.files, and scope.worktree=true so it works in an isolated git worktree; writers\' scopes must not overlap); successCriteria. A subagent only knows what you put in its spec.',
  "Subagents return a structured result: status, summary, findings with path:line evidence, and for writers the changed files. Their results are advisory: verify important claims by reading the cited code, and re-check changed files before telling the user the work is done. Writer changes are merged back into the workspace when the writer finishes.",
  'mode "wait" (default) blocks until all finish and returns the results; mode "background" returns agent ids immediately, then call agent_wait.',
].join("\n\n");

/** True when any spec in a (possibly not yet validated) delegate input can write files. */
function anyWriter(input: unknown): boolean {
  const agents = (input as { agents?: unknown } | null)?.agents;
  if (!Array.isArray(agents)) return true;
  return agents.some((a) => {
    const scope = (a as { scope?: { write?: unknown } } | null)?.scope;
    return scope?.write !== false && scope?.write !== undefined;
  });
}

/** Delegate and wait return handles in background mode and results otherwise. */
function isResult(x: unknown): x is SubagentResult {
  return typeof x === "object" && x !== null && "findings" in x && "usage" in x;
}

/**
 * What the lead agent sees for each finished subagent: the result plus what happened to
 * a writer's changes, and which findings cite evidence that does not check out. Subagent
 * output is advisory, never proof.
 */
export function describeSubagentResults(orchestrator: Orchestrator, items: unknown[]): unknown[] {
  return items.map((item) => {
    if (!isResult(item)) return item;
    const merge = orchestrator.getMergeInfo(item.id);
    const report = verifySubagentResult(item, {
      workspaceRoot: orchestrator.getWorkspaceRoot(),
      mainTreeChecksRan: merge?.checks?.ran === true && merge.checks.ok,
    });
    return {
      ...item,
      ...(merge ? { merge } : {}),
      verification: {
        advisory: UNVERIFIED_ADVISORY_HEADER,
        findings: `${report.findings.filter((f) => f.verified).length}/${report.findings.length} cite evidence that checks out`,
        unverifiedClaims: report.findings
          .filter((f) => !f.verified)
          .map((f) => ({
            claim: f.claim,
            problems: f.evidenceDetails
              .filter((d) => !d.valid)
              .map((d) => `${d.evidence}: ${d.reason}`),
          })),
        verifiedDone: report.verifiedDone,
      },
    };
  });
}

function failure(err: unknown): ToolExecutionResult<unknown> {
  const message = err instanceof Error ? err.message : String(err);
  const code = /^([A-Z][A-Z_]+):/.exec(message)?.[1] ?? "DELEGATE_FAILED";
  return { ok: false, error: message, code };
}

/**
 * Registered tool definitions for multi-agent delegation: delegate, agent_wait and
 * agent_cancel. `delegate` is R1 when any spec can write (so plan mode refuses it)
 * and R0 when every spec is read-only.
 */
export function createOrchestratorTools(orchestrator: Orchestrator): RegisteredTool[] {
  const orch = (ctx: ToolExecutionContext): Orchestrator => ctx.orchestrator ?? orchestrator;

  const delegate: RegisteredTool<DelegateInput> = {
    contract: defineToolContract({
      name: "delegate",
      description: DELEGATE_DESCRIPTION,
      inputSchema: delegateInputSchema,
      outputSchema: z.any(),
      risk: "R1",
      riskOf: (input) => (anyWriter(input) ? "R1" : "R0"),
      concurrencySafe: false,
    }),
    execute: async (args, ctx) => {
      try {
        const o = orch(ctx);
        const results = await o.delegate(args, { signal: ctx.signal });
        return { ok: true, data: describeSubagentResults(o, results) };
      } catch (err) {
        return failure(err);
      }
    },
  };

  const agentWait: RegisteredTool<AgentWaitInput> = {
    contract: defineToolContract({
      name: "agent_wait",
      description:
        "Wait for background subagents (started with delegate mode=background) to finish and return their results. Omit ids to wait for all of them. Results are advisory: verify them before relying on them.",
      inputSchema: agentWaitInputSchema,
      outputSchema: z.any(),
      risk: "R0",
      concurrencySafe: false,
    }),
    execute: async (args, ctx) => {
      try {
        const o = orch(ctx);
        return {
          ok: true,
          data: describeSubagentResults(o, await o.agentWait(args, { signal: ctx.signal })),
        };
      } catch (err) {
        return failure(err);
      }
    },
  };

  const agentCancel: RegisteredTool<AgentCancelInput> = {
    contract: defineToolContract({
      name: "agent_cancel",
      description: "Cancel running subagents by id (from delegate or /agents).",
      inputSchema: agentCancelInputSchema,
      outputSchema: z.any(),
      risk: "R0",
      concurrencySafe: false,
    }),
    execute: async (args, ctx) => {
      try {
        return { ok: true, data: { cancelled: await orch(ctx).agentCancel(args) } };
      } catch (err) {
        return failure(err);
      }
    },
  };

  return [
    delegate as unknown as RegisteredTool,
    agentWait as unknown as RegisteredTool,
    agentCancel as unknown as RegisteredTool,
  ];
}
