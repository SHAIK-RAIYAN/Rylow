import type { SubagentResult, SubagentSpec } from "@rylow/protocol";
import type { CheckpointManager } from "../session/checkpoints.js";
import type { SessionStore } from "../session/store.js";

/**
 * Orchestrator settings per CANONICAL_SPEC §8 & MULTI_AGENT §5
 */
export interface OrchestratorSettings {
  enabled: boolean;
  maxConcurrent: number;
  maxDepth: number;
  maxPerTask: number;
  maxPerSession: number;
  defaultTokenShare: number;
  defaultTimeoutSec: number;
  defaultMaxTurns: number;
  allowWritersWithoutWorktree: boolean;
  worktreeDir?: string | undefined;
  keepWorktrees?: boolean | undefined;
}

export type SubagentNodeStatus =
  | "pending"
  | "ready"
  | "running"
  | "completed"
  | "partial"
  | "failed"
  | "cancelled"
  | "timeout"
  | "budget_exceeded"
  | "skipped";

export interface SubagentNode {
  id: string; // agt_<id>
  specId: string; // user local handle or assigned ID
  spec: SubagentSpec;
  status: SubagentNodeStatus;
  dependsOn: string[];
  tokensReserved: number;
  costReservedUsd: number;
  tokensUsed: number;
  costUsedUsd: number;
  turnsUsed: number;
  startTime?: number | undefined;
  endTime?: number | undefined;
  abortController: AbortController;
  result?: SubagentResult | undefined;
  error?: string | undefined;
  worktreePath?: string | undefined;
  baseSha?: string | undefined;
  diff?: string | undefined;
  currentTool?: string | undefined;
}

export interface SubagentExecutionContext {
  cwd: string;
  depth: number;
  parentSessionId: string;
  signal: AbortSignal;
  onProgress?: ((message: string, percent?: number) => void) | undefined;
}

export type SubagentRunnerFn = (
  node: SubagentNode,
  context: SubagentExecutionContext,
) => Promise<SubagentResult>;

export interface OrchestratorOptions {
  settings?: Partial<OrchestratorSettings> | undefined;
  currentDepth?: number | undefined;
  sessionId?: string | undefined;
  sessionStore?: SessionStore | undefined;
  runnerFn?: SubagentRunnerFn | undefined;
  remainingSessionTokens?: number | undefined;
  remainingSessionCostUsd?: number | undefined;
  workspaceRoot?: string | undefined;
  checkpointManager?: CheckpointManager | undefined;
  onWarning?: ((message: string) => void) | undefined;
}

export interface SubagentSummary {
  id: string;
  specId: string;
  role: string;
  task: string;
  model: string;
  status: SubagentNodeStatus | SubagentResult["status"];
  turns: number;
  tokensUsed: number;
  costUsedUsd: number;
  budget?:
    | {
        maxTokens?: number | undefined;
        maxCostUsd?: number | undefined;
      }
    | undefined;
  startTime?: number | undefined;
  endTime?: number | undefined;
  elapsedMs: number;
  currentTool?: string | undefined;
  filesChanged?: number | undefined;
  error?: string | undefined;
  transcript: string;
}
