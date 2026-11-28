import { z } from "zod";

export const ledgerItemStatusSchema = z.enum([
  "pending",
  "in_progress",
  "done",
  "blocked",
  "dropped",
]);
export type LedgerItemStatus = z.infer<typeof ledgerItemStatusSchema>;

export const planItemSchema = z.object({
  id: z.string().describe("Unique short identifier for this plan step (e.g. 'step-1')."),
  title: z.string().max(200).describe("Short imperative task title (max 200 chars)."),
  status: ledgerItemStatusSchema.describe(
    "Current step status: 'pending', 'in_progress', 'done', 'blocked', or 'dropped'.",
  ),
  acceptance: z.string().optional().describe("Optional verification criteria for marking done."),
  evidence: z
    .array(z.string())
    .default([])
    .describe("Observed command outputs or file paths proving completion."),
});
export type PlanItem = z.infer<typeof planItemSchema>;

export const taskLedgerSchema = z.object({
  // Model-maintained
  objective: z.string().max(2000),
  constraints: z.array(z.object({ text: z.string(), source: z.string() })).default([]),
  plan: z.array(planItemSchema).default([]),
  decisions: z
    .array(
      z.object({
        id: z.string(),
        text: z.string(),
        rationale: z.string(),
        source: z.array(z.string()),
        supersedes: z.string().optional(),
      }),
    )
    .default([]),
  openQuestions: z
    .array(
      z.object({
        id: z.string(),
        text: z.string(),
        askedUser: z.boolean(),
      }),
    )
    .default([]),
  assumptions: z
    .array(
      z.object({
        text: z.string(),
        source: z.string().optional(),
      }),
    )
    .default([]),
  blockers: z
    .array(
      z.object({
        text: z.string(),
        since: z.string(),
      }),
    )
    .default([]),

  // Deterministic (computed from events)
  filesChanged: z
    .array(
      z.object({
        path: z.string(),
        ops: z.array(z.enum(["create", "edit", "patch", "move", "delete"])),
        lastEvent: z.string(),
        checkpoint: z.string(),
        symbols: z.array(z.string()).default([]),
      }),
    )
    .default([]),
  commands: z
    .array(
      z.object({
        cmd: z.string(),
        exitCode: z.number().nullable(),
        durationMs: z.number(),
        event: z.string(),
        outputDigest: z.string(),
      }),
    )
    .default([]),
  checks: z
    .array(
      z.object({
        kind: z.enum(["test", "lint", "typecheck", "build", "format"]),
        command: z.string(),
        status: z.enum(["pass", "fail", "error", "not_run"]),
        failing: z.array(z.string()).default([]),
        event: z.string(),
        atFilesVersion: z.string(),
      }),
    )
    .default([]),
  checkpoints: z
    .array(
      z.object({
        id: z.string(),
        event: z.string(),
        label: z.string(),
      }),
    )
    .default([]),
  subagents: z
    .array(
      z.object({
        id: z.string(),
        role: z.string(),
        status: z.string(),
        resultEvent: z.string().optional(),
      }),
    )
    .default([]),
  compactions: z
    .array(
      z.object({
        id: z.string(),
        span: z.tuple([z.string(), z.string()]),
        tier: z.enum(["T0", "T1"]),
      }),
    )
    .default([]),
  version: z.number().int().default(1),
});

export type TaskLedger = z.infer<typeof taskLedgerSchema>;

export function createEmptyTaskLedger(objective = ""): TaskLedger {
  return {
    objective,
    constraints: [],
    plan: [],
    decisions: [],
    openQuestions: [],
    assumptions: [],
    blockers: [],
    filesChanged: [],
    commands: [],
    checks: [],
    checkpoints: [],
    subagents: [],
    compactions: [],
    version: 1,
  };
}
