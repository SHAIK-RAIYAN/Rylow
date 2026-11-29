import type { ModelClient, ModelInfo } from "@rylow/ai";
import type {
  ApprovalMode,
  ModelInfo as ProtocolModelInfo,
  RiskLevel,
  RylowEvent,
} from "@rylow/protocol";
import type { PolicyEngine } from "../policy/engine.js";
import type { PolicyRule, SandboxContext } from "../policy/types.js";
import type { CheckpointManager } from "../session/checkpoints.js";
import type { SessionStore } from "../session/store.js";
import type { ToolRegistry } from "../tools/registry.js";

export type RunStatus =
  | "done"
  | "error"
  | "needs_input"
  | "blocked_loop"
  | "blocked_checks"
  | "budget_exceeded"
  | "cancelled"
  | "policy_denied";

export interface ToolApprovalPrompt {
  callId: string;
  name: string;
  args: Record<string, unknown>;
  risk: RiskLevel;
}

export interface ToolApprovalResponse {
  decision: "approve_once" | "approve_session" | "approve_always" | "deny" | "edit";
  reason?: string | undefined;
}

export interface RunInput {
  prompt: string;
  projectRoot: string;
  session?: SessionStore | undefined;
  model?: string | undefined;
  modelInfo?: ModelInfo | ProtocolModelInfo | undefined;
  effort?: string | undefined;
  maxOutputTokens?: number | undefined;
  mode?: ApprovalMode | undefined;
  maxTurns?: number | undefined;
  maxCostUsd?: number | null | undefined;
  settings?:
    | {
        agent?:
          | {
              maxTurns?: number | undefined;
              maxCostUsd?: number | null | undefined;
            }
          | undefined;
      }
    | undefined;
  systemPrompt?: string | undefined;
  stop?: string[] | undefined;
  signal?: AbortSignal | undefined;
  sandbox?: SandboxContext | undefined;
  rules?: PolicyRule[] | undefined;
  getRules?: (() => PolicyRule[]) | undefined;
  getMode?: (() => ApprovalMode) | undefined;
  isTrusted?: boolean | undefined;
  checks?:
    | {
        verifyOnFinish?: boolean | undefined;
        verifyAfterEdit?: boolean | undefined;
        verifyKinds?: string[] | undefined;
        maxFixAttempts?: number | undefined;
      }
    | undefined;
  routing?:
    | {
        fallback?: string[] | undefined;
        allowedProviders?: string[] | undefined;
        maxRetries?: number | undefined;
        retryBaseMs?: number | undefined;
        retryCapMs?: number | undefined;
        allowCrossProviderFallback?: boolean | undefined;
      }
    | undefined;
  onEvent?: ((event: RylowEvent) => void) | undefined;
  onApprovalRequest?: ((prompt: ToolApprovalPrompt) => Promise<ToolApprovalResponse>) | undefined;
}

export interface RunOutcome {
  status: RunStatus;
  exitCode: number;
  finalAnswer?: string | undefined;
  turns: number;
  events: RylowEvent[];
}

export interface RunnerDeps {
  modelClient: ModelClient;
  getModelClient?: ((modelId: string) => ModelClient) | undefined;
  toolRegistry: ToolRegistry;
  sessionStore?: SessionStore | undefined;
  checkpointManager?: CheckpointManager | undefined;
  policyEngine?: PolicyEngine | undefined;
}
