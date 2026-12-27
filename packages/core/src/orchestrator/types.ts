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
  /** Merge a writer's worktree into the workspace as soon as it completes (default true). */
  autoMerge: boolean;
  /** After a merge conflict that a rebase cannot fix, run the writer once more on the current code (default true). */
  rerunOnConflict?: boolean | undefined;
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
  merge?: SubagentMergeInfo | undefined;
  /** Extra system-prompt text from the agent definition (.rylow/agents/*.md or a built-in). */
  instructions?: string | undefined;
  /** The writer was already re-run once after a merge conflict. */
  rerun?: boolean | undefined;
  /** Set when the run was stopped for going over its token or cost budget. */
  budgetExceeded?: string | undefined;
  /** The result was handed to the lead agent (delegate in wait mode, or agent_wait). */
  reported?: boolean | undefined;
  /** The node's usage is already subtracted from the session pool. */
  charged?: boolean | undefined;
}

/** What happened to a writer's changes after it finished. */
export interface SubagentMergeInfo {
  status: "merged" | "conflict" | "nothing_to_merge" | "not_merged";
  filesChanged: string[];
  /** Why changes were not merged, or what the conflict was. */
  detail?: string | undefined;
  /** Post-merge checks: `ran` is false when they could not or must not run (for example needs approval). */
  checks?: { ran: boolean; ok: boolean; summary: string } | undefined;
  /** Patch file (relative to the session directory) holding the writer's changes. */
  patchRef?: string | undefined;
}

export interface SubagentExecutionContext {
  cwd: string;
  depth: number;
  parentSessionId: string;
  signal: AbortSignal;
  onProgress?: ((message: string, percent?: number) => void) | undefined;
  /**
   * Runners report every usage record here as it happens. The orchestrator adds it to the
   * node and aborts the run as soon as the token or cost budget is passed.
   */
  onUsage?: ((tokens: number, costUsd: number) => void) | undefined;
  /** Turn limit from settings.agents.defaultMaxTurns, for specs that set none. */
  defaultMaxTurns?: number | undefined;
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
  /**
   * Runs typecheck and tests in the main tree after a writer's changes were merged.
   * Must go through the normal policy path (it may decline to run: ran=false).
   */
  postMergeCheck?:
    | ((info: {
        subagentId: string;
        filesChanged: string[];
        signal: AbortSignal;
      }) => Promise<{ ran: boolean; ok: boolean; summary: string }>)
    | undefined;
  /** Agent definitions to resolve `agent: "<name>"` against (default: built-ins plus the folders below). */
  agentRegistry?: import("./agent-defs.js").AgentRegistry | undefined;
  /** Folders of `<name>.md` definitions, later ones win. Default: ~/.rylow/agents then <workspace>/.rylow/agents. */
  agentDirs?: ReadonlyArray<{ dir: string; source: "user" | "project" }> | undefined;
  /** How long a cancelled or timed-out run may keep going before its worktree is removed (ms, default 2000). */
  abortGraceMs?: number | undefined;
  /** Receives non-fatal problems such as a failed session append. Defaults to process.emitWarning. */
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
