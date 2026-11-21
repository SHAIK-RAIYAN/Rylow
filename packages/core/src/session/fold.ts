import type {
  ApprovalMode,
  CanonicalMessage,
  RiskLevel,
  RylowEvent,
  TaskLedger,
} from "@rylow/protocol";
import { createEmptyTaskLedger } from "@rylow/protocol";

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
 * Apply a single event to a session state (in-place mutation on working copy).
 */
export function applyEvent(state: SessionState, event: RylowEvent): void {
  state.lastEventId = event.id;
  state.meta.updatedAt = event.ts;
  if (!state.meta.id) {
    state.meta.id = event.session;
  }

  switch (event.type) {
    case "session.started": {
      state.meta.id = event.session;
      state.meta.projectId = event.data.projectId;
      state.meta.projectRoot = event.data.cwd;
      state.meta.createdAt = event.ts;
      state.meta.status = "active";
      state.model.main = event.data.model;
      state.mode = (event.data.mode as ApprovalMode) || "ask";
      break;
    }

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

      if (!state.ledger.objective) {
        state.ledger.objective = event.data.text.slice(0, 2000);
      }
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

      // Update deterministic ledger fields
      if (event.data.name === "shell") {
        state.ledger.commands.push({
          cmd: "shell",
          exitCode: 0,
          durationMs: 0,
          event: event.id,
          outputDigest: outputText.slice(0, 100),
        });
        if (state.ledger.commands.length > 50) {
          state.ledger.commands = state.ledger.commands.slice(-50);
        }
      }

      if (
        event.data.name === "write_file" ||
        event.data.name === "edit_file" ||
        event.data.name === "apply_patch"
      ) {
        const op =
          event.data.name === "write_file"
            ? "create"
            : event.data.name === "apply_patch"
              ? "patch"
              : "edit";

        let pathVal = "unknown";
        try {
          const parsed = JSON.parse(outputText);
          if (parsed && typeof parsed.path === "string") {
            pathVal = parsed.path;
          }
        } catch {
          pathVal = outputText.slice(0, 80);
        }

        const existingFile = state.ledger.filesChanged.find((f) => f.path === pathVal);
        if (existingFile) {
          if (!existingFile.ops.includes(op)) {
            existingFile.ops.push(op);
          }
          existingFile.lastEvent = event.id;
        } else {
          state.ledger.filesChanged.push({
            path: pathVal,
            ops: [op],
            lastEvent: event.id,
            checkpoint: state.ledger.checkpoints.at(-1)?.id ?? "cp_0",
            symbols: [],
          });
        }
      }
      break;
    }

    case "tool.failed": {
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
      state.ledger.version = event.data.version;
      break;
    }

    case "task.updated": {
      const existing = state.ledger.plan.find((p) => p.id === event.data.taskId);
      if (existing) {
        existing.title = event.data.title;
        existing.status = event.data.status;
        existing.evidence = event.data.evidence ?? [];
      } else {
        state.ledger.plan.push({
          id: event.data.taskId,
          title: event.data.title,
          status: event.data.status,
          evidence: event.data.evidence ?? [],
        });
      }
      state.ledger.version += 1;
      break;
    }

    case "checkpoint.created": {
      state.ledger.checkpoints.push({
        id: event.data.checkpointId,
        event: event.id,
        label: event.data.description ?? event.data.gitCommitSha,
      });
      break;
    }

    case "agent.spawned": {
      state.agents[event.data.agentId] = {
        id: event.data.agentId,
        role: event.data.role,
        status: "running",
      };
      state.ledger.subagents.push({
        id: event.data.agentId,
        role: event.data.role,
        status: "running",
      });
      break;
    }

    case "agent.completed": {
      const agt = state.agents[event.data.agentId];
      if (agt) {
        agt.status = "completed";
        agt.resultEventId = event.id;
      }
      const sub = state.ledger.subagents.find((s) => s.id === event.data.agentId);
      if (sub) {
        sub.status = "completed";
        sub.resultEvent = event.id;
      }
      break;
    }

    case "agent.failed": {
      const agt = state.agents[event.data.agentId];
      if (agt) agt.status = "failed";
      const sub = state.ledger.subagents.find((s) => s.id === event.data.agentId);
      if (sub) sub.status = "failed";
      break;
    }

    case "agent.cancelled": {
      const agt = state.agents[event.data.agentId];
      if (agt) agt.status = "cancelled";
      const sub = state.ledger.subagents.find((s) => s.id === event.data.agentId);
      if (sub) sub.status = "cancelled";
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

    case "usage.recorded": {
      state.usage.inputTokens += event.data.inputTokens;
      state.usage.outputTokens += event.data.outputTokens;
      if (event.data.cachedInputTokens) {
        state.usage.cacheReadInputTokens =
          (state.usage.cacheReadInputTokens ?? 0) + event.data.cachedInputTokens;
      }
      state.usage.totalTokens += event.data.inputTokens + event.data.outputTokens;
      if (event.data.costUsd) {
        state.usage.estimatedCostUsd += event.data.costUsd;
      }
      break;
    }

    case "context.compacted": {
      state.compactions.push({
        id: event.id,
        span: [event.id, event.id],
        tier: event.data.tier,
        summaryText: event.data.summaryArtifactId,
      });
      if (event.data.tier === "T0" || event.data.tier === "T1") {
        state.ledger.compactions.push({
          id: event.id,
          span: [event.id, event.id],
          tier: event.data.tier,
        });
      }
      break;
    }

    default:
      // Other events update lastEventId and ts without mutating session state
      break;
  }
}

/**
 * Pure function: fold(events) -> SessionState.
 * Same input stream of events always produces deep-equal SessionState.
 */
export function fold(events: Iterable<RylowEvent>): SessionState {
  const state = createInitialSessionState();
  for (const event of events) {
    applyEvent(state, event);
  }
  return state;
}
