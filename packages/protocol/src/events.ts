import { z } from "zod";
import { contextManifestDataSchema } from "./context.js";
import { rylowErrorDataSchema } from "./errors.js";
import { agentIdSchema, eventIdSchema, sessionIdSchema } from "./ids.js";
import { contentBlockSchema, toolResultContentBlockSchema } from "./messages.js";
import { compactionSummarySchema } from "./summary.js";

export const riskLevelSchema = z.enum(["R0", "R1", "R2", "R3"]);
export type RiskLevel = z.infer<typeof riskLevelSchema>;

// Shared event envelope base
const eventEnvelopeBase = {
  v: z.literal(1),
  id: eventIdSchema,
  ts: z.string().datetime(),
  session: sessionIdSchema,
  agent: agentIdSchema,
  parent: eventIdSchema.optional(),
};

// 1. Session events
export const sessionStartedEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("session.started"),
  data: z.object({
    projectId: z.string(),
    cwd: z.string(),
    model: z.string(),
    mode: z.string(),
  }),
});

export const sessionResumedEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("session.resumed"),
  data: z.object({
    projectId: z.string(),
    resumedFromEventId: eventIdSchema,
  }),
});

export const sessionEndedEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("session.ended"),
  data: z.object({
    reason: z.enum(["user_exit", "done", "cancelled", "error", "budget_exceeded"]),
  }),
});

const modeSchema = z.enum(["plan", "ask", "auto-edit", "auto", "yolo"]);

/** The approval mode changed during the session (so resume restores the latest one). */
export const modeChangedEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("mode.changed"),
  data: z.object({
    previousMode: modeSchema.optional(),
    newMode: modeSchema,
  }),
});

/** A session was created from another one (fork, or rewind to an earlier user turn). */
export const sessionForkedEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("session.forked"),
  data: z.object({
    fromSessionId: z.string(),
    /** Last event copied from the source session (all of it when absent). */
    atEventId: eventIdSchema.optional(),
    kind: z.enum(["fork", "rewind"]),
    /** Rewind only: the file checkpoint that was restored, when there was one. */
    restoredCheckpointId: z.string().optional(),
  }),
});

// 2. Turn events
export const turnStartedEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("turn.started"),
  data: z.object({
    turnId: z.string(),
    userMessage: z.string().optional(),
  }),
});

export const turnCompletedEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("turn.completed"),
  data: z.object({
    turnId: z.string(),
    status: z.enum(["success", "error", "cancelled", "interrupted"]),
  }),
});

// 3. Messages & reasoning
export const userMessageEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("user.message"),
  data: z.object({
    text: z.string(),
    /**
     * "loop" marks text the agent loop wrote itself (continue prompts,
     * verification feedback, doom-loop notices), not something the user typed.
     */
    origin: z.enum(["user", "loop"]).optional(),
  }),
});

export const assistantDeltaEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("assistant.delta"),
  data: z.object({
    textDelta: z.string(),
  }),
});

export const assistantMessageEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("assistant.message"),
  data: z.object({
    content: z.array(contentBlockSchema),
  }),
});

export const reasoningDeltaEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("reasoning.delta"),
  data: z.object({
    reasoningDelta: z.string(),
  }),
});

export const reasoningMessageEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("reasoning.message"),
  data: z.object({
    text: z.string().optional(),
    opaque: z.string().optional(),
    signature: z.string().optional(),
    provider: z.string().optional(),
    model: z.string().optional(),
  }),
});

// 4. Tool calls & approvals
export const toolProposedEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("tool.proposed"),
  data: z.object({
    callId: z.string(),
    name: z.string(),
    args: z.record(z.string(), z.unknown()),
    risk: riskLevelSchema,
  }),
});

export const toolApprovalRequestedEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("tool.approval.requested"),
  data: z.object({
    callId: z.string(),
    name: z.string(),
    args: z.record(z.string(), z.unknown()),
    risk: riskLevelSchema,
    explanation: z.string().optional(),
    promptOptions: z.array(z.string()),
  }),
});

export const toolApprovalResolvedEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("tool.approval.resolved"),
  data: z.object({
    callId: z.string(),
    decision: z.enum(["approve_once", "approve_session", "approve_always", "deny", "edit"]),
    editedArgs: z.record(z.string(), z.unknown()).optional(),
    reason: z.string().optional(),
  }),
});

export const toolStartedEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("tool.started"),
  data: z.object({
    callId: z.string(),
    name: z.string(),
    args: z.record(z.string(), z.unknown()),
  }),
});

export const toolOutputDeltaEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("tool.output.delta"),
  data: z.object({
    callId: z.string(),
    outputDelta: z.string(),
    stream: z.enum(["stdout", "stderr"]),
  }),
});

export const toolCompletedEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("tool.completed"),
  data: z.object({
    callId: z.string(),
    name: z.string(),
    content: z.union([z.string(), z.array(toolResultContentBlockSchema)]),
    ok: z.boolean(),
    artifactId: z.string().optional(),
  }),
});

export const toolFailedEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("tool.failed"),
  data: z.object({
    callId: z.string(),
    name: z.string(),
    error: z.string(),
    code: z.string().optional(),
  }),
});

export const toolCancelledEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("tool.cancelled"),
  data: z.object({
    callId: z.string(),
    name: z.string(),
    partialOutput: z.string().optional(),
  }),
});

// 5. Plan & Task ledger
export const planUpdatedEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("plan.updated"),
  data: z.object({
    plan: z.string(),
    version: z.number(),
  }),
});

export const taskUpdatedEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("task.updated"),
  data: z.object({
    taskId: z.string(),
    title: z.string(),
    status: z.enum(["pending", "in_progress", "done", "blocked", "dropped"]),
    evidence: z.array(z.string()).optional(),
  }),
});

// 6. Context & Compaction
export const contextManifestEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("context.manifest"),
  data: contextManifestDataSchema,
});

export const contextCompactedEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("context.compacted"),
  data: z.object({
    tier: z.enum(["T0", "T1", "T2"]),
    beforeTokens: z.number(),
    afterTokens: z.number(),
    summaryArtifactId: z.string().optional(),
    /** First and last message-bearing event of the span the summary replaces (T1). */
    spanFromEventId: z.string().optional(),
    spanToEventId: z.string().optional(),
    /** The summary shown to the model in place of the span. */
    summaryMarkdown: z.string().optional(),
    /** Structured summaries in force after this compaction (feeds the next one). */
    summaries: z.array(compactionSummarySchema).optional(),
  }),
});

/**
 * Tool results this session replaced with a stub (tool call id -> stub text), recorded as a
 * delta. Replaying them on resume keeps the request prefix byte-identical, so prompt caching
 * survives a restart.
 */
export const contextMasksEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("context.masks"),
  data: z.object({ masks: z.record(z.string(), z.string()) }),
});

export const contextRecalledEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("context.recalled"),
  data: z.object({
    query: z.string(),
    resultsCount: z.number(),
    eventIds: z.array(eventIdSchema),
  }),
});

// 7. Checkpoints
export const checkpointCreatedEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("checkpoint.created"),
  data: z.object({
    checkpointId: z.string(),
    gitCommitSha: z.string(),
    description: z.string().optional(),
  }),
});

export const checkpointRestoredEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("checkpoint.restored"),
  data: z.object({
    checkpointId: z.string(),
    gitCommitSha: z.string(),
  }),
});

// 8. Agents & Subagents
export const agentSpawnedEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("agent.spawned"),
  data: z.object({
    agentId: z.string(),
    role: z.string(),
    task: z.string(),
    mode: z.enum(["read", "write"]),
  }),
});

export const agentProgressEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("agent.progress"),
  data: z.object({
    agentId: z.string(),
    message: z.string(),
    percent: z.number().optional(),
  }),
});

export const agentCompletedEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("agent.completed"),
  data: z.object({
    agentId: z.string(),
    status: z.enum(["success", "failure"]),
    summary: z.string(),
  }),
});

export const agentFailedEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("agent.failed"),
  data: z.object({
    agentId: z.string(),
    error: z.string(),
  }),
});

export const agentCancelledEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("agent.cancelled"),
  data: z.object({
    agentId: z.string(),
    reason: z.string().optional(),
  }),
});

export const agentMergedEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("agent.merged"),
  data: z.object({
    agentId: z.string(),
    filesChanged: z.array(z.string()),
    checksPassed: z.boolean(),
  }),
});

export const agentMergeConflictEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("agent.merge_conflict"),
  data: z.object({
    agentId: z.string(),
    conflictedFiles: z.array(z.string()).optional(),
    error: z.string(),
  }),
});

// 9. Model switching & Fallback
export const modelSwitchedEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("model.switched"),
  data: z.object({
    previousModel: z.string(),
    newModel: z.string(),
    role: z.string().optional(),
    droppedBlocks: z.number().int().optional(),
    mappedNames: z.record(z.string(), z.string()).optional(),
  }),
});

export const providerFallbackEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("provider.fallback"),
  data: z.object({
    fromProvider: z.string(),
    toProvider: z.string(),
    fromModel: z.string().optional(),
    toModel: z.string().optional(),
    reason: z.string(),
  }),
});

/** A request is waiting to be retried (rate limit, overload, network). Drives "Retrying in 4s (rate limited)". */
export const providerRetryEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("provider.retry"),
  data: z.object({
    /** 1-based number of the retry about to run. */
    attempt: z.number().int().positive(),
    maxAttempts: z.number().int().positive(),
    delayMs: z.number().int().nonnegative(),
    reason: z.enum(["rate_limited", "overloaded", "network", "server"]),
    provider: z.string().optional(),
    /** Ready-to-show text, e.g. "Retrying in 4s (rate limited)". */
    label: z.string(),
  }),
});

// 10. Usage & Budgets
export const usageRecordedEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("usage.recorded"),
  data: z.object({
    inputTokens: z.number(),
    outputTokens: z.number(),
    cachedInputTokens: z.number().optional(),
    cacheWriteTokens: z.number().optional(),
    /** Share of this request's input served from the prompt cache (0 to 1); absent when unknown. */
    cacheHitRate: z.number().min(0).max(1).optional(),
    /** True when the cache read was far below the previous request's prefix without a known reason. */
    cacheMiss: z.boolean().optional(),
    reasoningTokens: z.number().optional(),
    costUsd: z.number().optional(),
    costSource: z.enum(["catalog", "provider-reported", "unknown", "free"]).optional(),
    /** Model that served the request ("provider/model-id"), so /cost can attribute it. */
    model: z.string().optional(),
    /** "main" for the chat's own requests, else the helper's role. */
    role: z.string().optional(),
  }),
});

export const budgetWarningEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("budget.warning"),
  data: z.object({
    metric: z.enum(["tokens", "cost", "turns", "wallclock"]),
    used: z.number(),
    limit: z.number(),
    percent: z.number(),
  }),
});

export const budgetExceededEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("budget.exceeded"),
  data: z.object({
    metric: z.enum(["tokens", "cost", "turns", "wallclock"]),
    used: z.number(),
    limit: z.number(),
  }),
});

// 11. Errors
export const errorRaisedEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("error.raised"),
  data: z.object({
    error: rylowErrorDataSchema,
    /** "warning" marks a problem the run recovered from; absent means "error". */
    severity: z.enum(["error", "warning"]).optional(),
  }),
});

// 12. Project Memory
export const memoryProposedEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("memory.proposed"),
  data: z.object({
    scope: z.enum(["session", "project"]),
    kind: z.string(),
    text: z.string(),
  }),
});

export const memoryAcceptedEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("memory.accepted"),
  data: z.object({
    memoryId: z.string(),
    scope: z.enum(["session", "project"]),
    text: z.string(),
  }),
});

// 13. Hooks
export const hookStartedEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("hook.started"),
  data: z.object({
    hook: z.string(),
    command: z.string(),
  }),
});

export const hookCompletedEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("hook.completed"),
  data: z.object({
    hook: z.string(),
    exitCode: z.number(),
    durationMs: z.number(),
  }),
});

// 14. Headless run.result (final NDJSON line)
export const runResultEventSchema = z.object({
  ...eventEnvelopeBase,
  type: z.literal("run.result"),
  data: z.object({
    status: z.enum(["success", "error", "needs_input", "blocked", "budget_exceeded", "cancelled"]),
    exitCode: z.number(),
    summary: z.string().optional(),
    totalUsage: z.record(z.string(), z.number()).optional(),
  }),
});
export type RunResultEvent = z.infer<typeof runResultEventSchema>;

// Union of all events
export const rylowEventSchema = z.discriminatedUnion("type", [
  sessionStartedEventSchema,
  sessionResumedEventSchema,
  sessionEndedEventSchema,
  modeChangedEventSchema,
  sessionForkedEventSchema,
  turnStartedEventSchema,
  turnCompletedEventSchema,
  userMessageEventSchema,
  assistantDeltaEventSchema,
  assistantMessageEventSchema,
  reasoningDeltaEventSchema,
  reasoningMessageEventSchema,
  toolProposedEventSchema,
  toolApprovalRequestedEventSchema,
  toolApprovalResolvedEventSchema,
  toolStartedEventSchema,
  toolOutputDeltaEventSchema,
  toolCompletedEventSchema,
  toolFailedEventSchema,
  toolCancelledEventSchema,
  planUpdatedEventSchema,
  taskUpdatedEventSchema,
  contextManifestEventSchema,
  contextCompactedEventSchema,
  contextMasksEventSchema,
  contextRecalledEventSchema,
  checkpointCreatedEventSchema,
  checkpointRestoredEventSchema,
  agentSpawnedEventSchema,
  agentProgressEventSchema,
  agentCompletedEventSchema,
  agentFailedEventSchema,
  agentCancelledEventSchema,
  agentMergedEventSchema,
  agentMergeConflictEventSchema,
  modelSwitchedEventSchema,
  providerFallbackEventSchema,
  providerRetryEventSchema,
  usageRecordedEventSchema,
  budgetWarningEventSchema,
  budgetExceededEventSchema,
  errorRaisedEventSchema,
  memoryProposedEventSchema,
  memoryAcceptedEventSchema,
  hookStartedEventSchema,
  hookCompletedEventSchema,
  runResultEventSchema,
]);

export type RylowEvent = z.infer<typeof rylowEventSchema>;

/** Why a stored or streamed event line was not turned into an event. */
export type EventParseFailure = "invalid_json" | "newer_version" | "unknown_type" | "invalid";

export type EventParseResult =
  | { ok: true; event: RylowEvent }
  | { ok: false; reason: EventParseFailure; type?: string | undefined };

/**
 * Parses one event for a reader that must survive newer writers: an event of a newer
 * envelope version or an unknown type is reported as such (so the reader can skip it
 * and say so once) instead of looking like corruption.
 */
export function parseEventLenient(input: unknown): EventParseResult {
  let raw = input;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return { ok: false, reason: "invalid_json" };
    }
  }
  if (typeof raw !== "object" || raw === null) return { ok: false, reason: "invalid" };
  const obj = raw as { v?: unknown; type?: unknown };
  const type = typeof obj.type === "string" ? obj.type : undefined;
  if (typeof obj.v === "number" && obj.v > 1) return { ok: false, reason: "newer_version", type };
  const parsed = rylowEventSchema.safeParse(raw);
  if (parsed.success) return { ok: true, event: parsed.data };
  const known = rylowEventSchema.options.some(
    (o) => (o.shape.type as { value?: string }).value === type,
  );
  return { ok: false, reason: known ? "invalid" : "unknown_type", type };
}
export type EventType = RylowEvent["type"];

/**
 * Returns JSON Schema for all event types (for NDJSON consumers)
 */
export function getEventJsonSchema(): Record<string, unknown> {
  // In Zod 4, z.toJSONSchema is the standard method
  if (
    typeof (z as unknown as { toJSONSchema?: (s: unknown) => Record<string, unknown> })
      .toJSONSchema === "function"
  ) {
    return (z as unknown as { toJSONSchema: (s: unknown) => Record<string, unknown> }).toJSONSchema(
      rylowEventSchema,
    );
  }
  // Fallback descriptor
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: "RylowEvent",
    type: "object",
  };
}
