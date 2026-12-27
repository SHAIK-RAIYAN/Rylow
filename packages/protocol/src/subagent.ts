import { z } from "zod";

/**
 * Subagent specification for `delegate` tool.
 * Normative reference: CANONICAL_SPEC §8, MULTI_AGENT.md §3
 */
export const subagentSpecSchema = z.object({
  id: z
    .string()
    .regex(/^[a-z0-9-]{1,32}$/)
    .optional(),
  /** Name of an agent definition (built-in explore/review/test/write or .rylow/agents/<name>.md). */
  agent: z.string().optional(),
  /** Free-form role label; defaults to the agent name. */
  role: z.string().default(""),
  task: z.string().min(10).max(4000),
  inputs: z
    .object({
      files: z.array(z.string()).default([]),
      context: z.string().max(4000).optional(),
      ledgerSlice: z
        .array(z.enum(["objective", "constraints", "decisions", "plan"]))
        .default(["objective", "constraints"]),
    })
    .default({
      files: [],
      ledgerSlice: ["objective", "constraints"],
    }),
  dependsOn: z.array(z.string()).default([]),
  scope: z
    .object({
      write: z.boolean().default(false),
      files: z.array(z.string()).default([]),
      worktree: z.boolean().default(false),
      network: z.boolean().default(false),
      tools: z.array(z.string()).optional(),
    })
    .default({
      write: false,
      files: [],
      worktree: false,
      network: false,
    }),
  model: z.string().optional(),
  effort: z.enum(["minimal", "low", "medium", "high", "max"]).optional(),
  budget: z
    .object({
      maxTokens: z.number().int().positive().optional(),
      maxCostUsd: z.number().positive().optional(),
      maxTurns: z.number().int().positive().max(200).optional(),
      timeoutSec: z.number().int().positive().max(7200).optional(),
    })
    .default({}),
  successCriteria: z.string().max(1000).default("Task objective achieved successfully."),
  output: z.enum(["findings", "patch", "report", "review"]).default("findings"),
});

export type SubagentSpec = z.infer<typeof subagentSpecSchema>;

/**
 * Input for the `delegate` tool.
 */
export const delegateInputSchema = z.object({
  agents: z.array(subagentSpecSchema).min(1).max(8),
  mode: z.enum(["wait", "background"]).default("wait"),
});

export type DelegateInput = z.infer<typeof delegateInputSchema>;

/**
 * Subagent result contract.
 * Normative reference: MULTI_AGENT.md §3.1
 */
export const subagentResultSchema = z.object({
  id: z.string(),
  role: z.string(),
  status: z.enum(["completed", "partial", "failed", "cancelled", "timeout", "budget_exceeded"]),
  summary: z.string().max(6000),
  findings: z
    .array(
      z.object({
        claim: z.string(),
        evidence: z.array(z.string()).min(1),
        confidence: z.enum(["high", "medium", "low"]),
      }),
    )
    .default([]),
  artifacts: z
    .array(
      z.object({
        kind: z.enum(["patch", "log", "report", "file"]),
        ref: z.string(),
        bytes: z.number().int(),
      }),
    )
    .default([]),
  filesChanged: z.array(z.string()).default([]),
  checks: z
    .array(
      z.object({
        command: z.string(),
        status: z.enum(["pass", "fail", "error"]),
        event: z.string(),
      }),
    )
    .default([]),
  assumptions: z.array(z.string()).default([]),
  risks: z.array(z.string()).default([]),
  usage: z.object({
    inputTokens: z.number(),
    outputTokens: z.number(),
    costUsd: z.number().nullable(),
    turns: z.number(),
  }),
  transcript: z.string(),
});

export type SubagentResult = z.infer<typeof subagentResultSchema>;

/**
 * Input for `agent_wait` tool.
 */
export const agentWaitInputSchema = z.object({
  ids: z.array(z.string()).optional(),
  timeoutSec: z.number().positive().max(7200).optional(),
});

export type AgentWaitInput = z.infer<typeof agentWaitInputSchema>;

/**
 * Input for `agent_cancel` tool.
 */
export const agentCancelInputSchema = z.object({
  ids: z.array(z.string()).min(1),
  reason: z.string().optional(),
});

export type AgentCancelInput = z.infer<typeof agentCancelInputSchema>;
