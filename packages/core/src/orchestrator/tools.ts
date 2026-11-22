import {
  type AgentCancelInput,
  type AgentWaitInput,
  agentCancelInputSchema,
  agentWaitInputSchema,
  type DelegateInput,
  delegateInputSchema,
} from "@rylow/protocol";
import type { Orchestrator } from "./orchestrator.js";

/**
 * Creates canonical tool definitions for multi-agent delegation.
 * Normative reference: CANONICAL_SPEC §8, MULTI_AGENT §3
 */
export function createOrchestratorTools(orchestrator: Orchestrator) {
  return [
    {
      name: "delegate",
      description:
        "Delegate tasks to one or more specialized subagents executing in isolated contexts.",
      risk: "R0" as const,
      inputSchema: delegateInputSchema,
      execute: async (args: DelegateInput) => {
        return orchestrator.delegate(args);
      },
    },
    {
      name: "agent_wait",
      description: "Wait for running background subagents to finish and collect their results.",
      risk: "R0" as const,
      inputSchema: agentWaitInputSchema,
      execute: async (args: AgentWaitInput) => {
        return orchestrator.agentWait(args);
      },
    },
    {
      name: "agent_cancel",
      description: "Cancel active subagents by ID.",
      risk: "R0" as const,
      inputSchema: agentCancelInputSchema,
      execute: async (args: AgentCancelInput) => {
        return orchestrator.agentCancel(args);
      },
    },
  ];
}
