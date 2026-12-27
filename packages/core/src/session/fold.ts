import type {
  ApprovalMode,
  CanonicalMessage,
  RiskLevel,
  RylowEvent,
  CompactionSummary as StructuredSummary,
  TaskLedger,
} from "@rylow/protocol";
import { createEmptyTaskLedger } from "@rylow/protocol";
import { applyEventToLedger } from "../context/ledger.js";

export type SessionStatus = "active" | "ended" | "interrupted" | "waiting_approval";

export interface SessionMeta {
  id: string;
  projectId: string;
  projectRoot: string;
  title?: string | undefined;
  status: SessionStatus;
  createdAt?: string | undefined;
  updatedAt?: string | undefined;
}

export interface ApprovalRequest {
  id: string;
  callId: string;
  tool: string;
  input: unknown;
  risk: RiskLevel;
  status: "pending" | "approved" | "rejected";
  reason?: string | undefined;
}

export interface AgentStatus {
  id: string;
  role: string;
  status: "running" | "completed" | "failed" | "cancelled";
  resultEventId?: string | undefined;
}

export interface UsageTotals {
  inputTokens: number;
  outputTokens: number;
  cacheCreationInputTokens?: number | undefined;
  cacheReadInputTokens?: number | undefined;
  totalTokens: number;
  estimatedCostUsd: number;
}

export interface CompactionSummary {
  id: string;
  span: [string, string];
  tier: "T0" | "T1" | "T2";
  summaryText?: string | undefined;
}

export interface SessionState {
  meta: SessionMeta;
  messages: CanonicalMessage[];
  ledger: TaskLedger;
  compactions: CompactionSummary[];
  /** Structured summaries in force after the latest T1 compaction (absent in old snapshots). */
  summaries?: StructuredSummary[] | undefined;
  /** Arguments of proposed tool calls without a result yet (ledger file tracking). */
  pendingCallArgs?: Record<string, unknown> | undefined;
  model: {
    main: string;
    roles: Record<string, string>;
  };
  effort: string;
  mode: ApprovalMode;
  pendingApprovals: ApprovalRequest[];
  agents: Record<string, AgentStatus>;
  usage: UsageTotals;
  lastEventId?: string | undefined;
}

/**
 * Creates an empty initial session state.
 */
export function createInitialSessionState(
  sessionId = "",
  projectId = "",
  projectRoot = "",
): SessionState {
  return {
    meta: {
      id: sessionId,
      projectId,
      projectRoot,
      status: "active",
    },
    messages: [],
    ledger: createEmptyTaskLedger(),
    compactions: [],
    model: {
      main: "default",
      roles: {},
    },
    effort: "medium",
    mode: "ask",
    pendingApprovals: [],
    agents: {},
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
      totalTokens: 0,
      estimatedCostUsd: 0,
    },
  };
}

/**
 * True when `callId` is a tool call of the latest assistant message that has
 * no result yet. Results for anything else (checks the loop runs itself,
 * duplicates) stay out of the model history, which must pair every tool_call
 * with exactly one tool_result.
 */
function awaitsToolResult(messages: SessionState["messages"], callId: string): boolean {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (!msg) continue;
    if (msg.role === "tool") {
      if (msg.content.some((b) => b.type === "tool_result" && b.toolCallId === callId)) {
        return false;
      }
      continue;
    }
    return (
      msg.role === "assistant" && msg.content.some((b) => b.type === "tool_call" && b.id === callId)
    );
  }
  return false;
}

/** Heading of the message that stands in for compacted history. */
export const SUMMARY_PREFIX = "[Summary of earlier conversation]\n";

/**
 * True when replacing messages[from..to] keeps every tool call paired with
 * its result: the span must not begin with a result or end on a call whose
 * result lies after it.
 */
export function isSafeCompactionCut(
  messages: readonly CanonicalMessage[],
  from: number,
  to: number,
): boolean {
  if (messages[from]?.role === "tool") return false;
  return messages[to + 1]?.role !== "tool";
}

/**
 * Apply a single event to a session state (in-place mutation on working copy).
 */
const MODES: ReadonlySet<string> = new Set(["plan", "ask", "auto-edit", "auto", "yolo"]);

export function applyEvent(state: SessionState, event: RylowEvent): void {
  state.lastEventId = event.id;
  state.meta.updatedAt = event.ts;
  if (!state.meta.id) {
    state.meta.id = event.session;
  }

  // 1. Delegate ledger update to pure ledger projector
  state.pendingCallArgs ??= {};
  applyEventToLedger(state.ledger, event, state.meta.projectRoot, state.pendingCallArgs);

  switch (event.type) {
    case "session.started": {
      state.meta.id = event.session;
      state.meta.projectId = event.data.projectId;
      state.meta.projectRoot = event.data.cwd;
      state.meta.createdAt = event.ts;
      state.meta.status = "active";
      state.model.main = event.data.model;
      // An unknown string (written by a newer Rylow, or by hand) must never loosen the mode.
      state.mode = MODES.has(event.data.mode) ? (event.data.mode as ApprovalMode) : "ask";
      break;
    }

    case "mode.changed": {
      state.mode = event.data.newMode;
      break;
    }

    case "session.forked":
      break;

    case "session.resumed": {
      state.meta.status = "active";
      state.meta.projectId = event.data.projectId;
      break;
    }

    case "session.ended": {
      state.meta.status = "ended";
      break;
    }

    case "user.message": {
      state.messages.push({
        id: event.id,
        role: "user",
        content: [{ type: "text", text: event.data.text }],
        ts: event.ts,
      });
      break;
    }

    case "assistant.message": {
      state.messages.push({
        id: event.id,
        role: "assistant",
        content: event.data.content,
        ts: event.ts,
      });
      break;
    }

    case "tool.approval.requested": {
      state.pendingApprovals.push({
        id: event.id,
        callId: event.data.callId,
        tool: event.data.name,
        input: event.data.args,
        risk: event.data.risk,
        status: "pending",
      });
      state.meta.status = "waiting_approval";
      break;
    }

    case "tool.approval.resolved": {
      const existing = state.pendingApprovals.find((a) => a.callId === event.data.callId);
      if (existing) {
        existing.status = event.data.decision.startsWith("approve") ? "approved" : "rejected";
        existing.reason = event.data.reason;
      }
      const hasPending = state.pendingApprovals.some((a) => a.status === "pending");
      if (!hasPending && state.meta.status === "waiting_approval") {
        state.meta.status = "active";
      }
      break;
    }

    case "tool.completed": {
      if (!awaitsToolResult(state.messages, event.data.callId)) break;
      const outputText =
        typeof event.data.content === "string"
          ? event.data.content
          : JSON.stringify(event.data.content);

      state.messages.push({
        id: event.id,
        role: "tool",
        content: [
          {
            type: "tool_result",
            toolCallId: event.data.callId,
            name: event.data.name,
            content: outputText,
            ok: event.data.ok,
            artifactId: event.data.artifactId,
          },
        ],
        ts: event.ts,
      });
      break;
    }

    case "tool.failed": {
      if (!awaitsToolResult(state.messages, event.data.callId)) break;
      state.messages.push({
        id: event.id,
        role: "tool",
        content: [
          {
            type: "tool_result",
            toolCallId: event.data.callId,
            name: event.data.name,
            content: event.data.error,
            ok: false,
            error: event.data.error,
          },
        ],
        ts: event.ts,
      });
      break;
    }

    case "tool.cancelled": {
      if (!awaitsToolResult(state.messages, event.data.callId)) break;
      state.messages.push({
        id: event.id,
        role: "tool",
        content: [
          {
            type: "tool_result",
            toolCallId: event.data.callId,
            name: event.data.name,
            content: event.data.partialOutput ?? "Tool cancelled",
            ok: false,
            error: "Tool cancelled",
          },
        ],
        ts: event.ts,
      });
      break;
    }

    case "plan.updated": {
      break;
    }

    case "task.updated": {
      break;
    }

    case "checkpoint.created": {
      break;
    }

    case "agent.spawned": {
      state.agents[event.data.agentId] = {
        id: event.data.agentId,
        role: event.data.role,
        status: "running",
      };
      break;
    }

    case "agent.completed": {
      const agt = state.agents[event.data.agentId];
      if (agt) {
        // A partial result is reported as status "failure": do not show it as completed.
        agt.status = event.data.status === "failure" ? "failed" : "completed";
        agt.resultEventId = event.id;
      }
      break;
    }

    case "agent.failed": {
      const agt = state.agents[event.data.agentId];
      if (agt) agt.status = "failed";
      break;
    }

    case "agent.cancelled": {
      const agt = state.agents[event.data.agentId];
      if (agt) agt.status = "cancelled";
      break;
    }

    case "model.switched": {
      if (event.data.role === "main" || !event.data.role) {
        state.model.main = event.data.newModel;
      } else {
        state.model.roles[event.data.role] = event.data.newModel;
      }
      break;
    }

    case "provider.fallback": {
      if (event.data.toModel) {
        state.model.main = event.data.toModel;
      }
      break;
    }

    case "usage.recorded": {
      state.usage.inputTokens += event.data.inputTokens;
      state.usage.outputTokens += event.data.outputTokens;
      if (event.data.cachedInputTokens) {
        state.usage.cacheReadInputTokens =
          (state.usage.cacheReadInputTokens ?? 0) + event.data.cachedInputTokens;
      }
      if (event.data.cacheWriteTokens) {
        state.usage.cacheCreationInputTokens =
          (state.usage.cacheCreationInputTokens ?? 0) + event.data.cacheWriteTokens;
      }
      state.usage.totalTokens += event.data.inputTokens + event.data.outputTokens;
      if (event.data.costUsd) {
        state.usage.estimatedCostUsd += event.data.costUsd;
      }
      break;
    }

    case "context.compacted": {
      const { spanFromEventId, spanToEventId, summaryMarkdown } = event.data;
      state.compactions.push({
        id: event.id,
        span: [spanFromEventId ?? event.id, spanToEventId ?? event.id],
        tier: event.data.tier,
        summaryText: summaryMarkdown ?? event.data.summaryArtifactId,
      });
      // The ledger records the compaction itself (applyEventToLedger above).
      if (event.data.summaries) state.summaries = event.data.summaries;
      if (event.data.tier === "T1" && spanFromEventId && spanToEventId && summaryMarkdown) {
        const from = state.messages.findIndex((m) => m.id === spanFromEventId);
        const to = state.messages.findIndex((m) => m.id === spanToEventId);
        if (from !== -1 && to >= from && isSafeCompactionCut(state.messages, from, to)) {
          state.messages.splice(from, to - from + 1, {
            id: event.id,
            role: "user",
            content: [{ type: "text", text: `${SUMMARY_PREFIX}${summaryMarkdown}` }],
            ts: event.ts,
          });
        }
      }
      break;
    }

    default:
      // Other events update lastEventId and ts without mutating session state
      break;
  }
}

/**
 * Pure function: fold(events, initialState?) -> SessionState.
 * Same input stream of events always produces deep-equal SessionState.
 * When initialState is provided (e.g. from a snapshot), replaying starts from that state.
 */
export function fold(events: Iterable<RylowEvent>, initialState?: SessionState): SessionState {
  const state = initialState ? structuredClone(initialState) : createInitialSessionState();
  for (const event of events) {
    applyEvent(state, event);
  }
  return state;
}
