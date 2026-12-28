import type { ModelClient, ModelInfo } from "@rylow/ai";
import type { ApprovalMode, PerfTrace, RiskLevel, RylowEvent } from "@rylow/protocol";
import type { ContextBudgeterSettings } from "../context/budgeter.js";
import type { SummarizerFn } from "../context/compaction-t1.js";
import type { ToolHooks } from "../hooks/tool-hooks.js";
import type { Orchestrator } from "../orchestrator/orchestrator.js";
import type { PolicyEngine } from "../policy/engine.js";
import type { PolicyRule, SandboxContext } from "../policy/types.js";
import type { CheckpointManager } from "../session/checkpoints.js";
import type { SqliteSessionIndex } from "../session/index-sqlite.js";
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
  /** True for checks the loop runs itself after an edit (declining just skips them). */
  verification?: boolean | undefined;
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
  mode?: ApprovalMode | undefined;
  /** Model turns before the run returns needs_input; defaults to 200. */
  maxTurns?: number | undefined;
  /** Stop with budget_exceeded once this run's reported cost passes this (null: no limit). */
  maxCostUsd?: number | null | undefined;
  /**
   * Catalog metadata for `model` (family, window, max output, reasoning caps).
   * When omitted a conservative fallback is synthesized from the provider prefix.
   */
  modelInfo?: ModelInfo | undefined;
  /** Requested reasoning effort; sent only when the model supports that level. */
  effort?: string | undefined;
  /** Output token cap; defaults to min(modelInfo.maxOutput ?? 16384, 64000). */
  maxOutputTokens?: number | undefined;
  systemPrompt?: string | undefined;
  /** Role named on usage events and request metadata; defaults to "main". */
  role?: string | undefined;
  stop?: string[] | undefined;
  signal?: AbortSignal | undefined;
  sandbox?: SandboxContext | undefined;
  rules?: PolicyRule[] | undefined;
  /**
   * Extra rules read before every tool call (session approvals, settings,
   * project-local rules), so approvals given mid-run apply immediately.
   */
  getRules?: (() => PolicyRule[]) | undefined;
  /** Current approval mode, read per call; overrides `mode` (e.g. /mode mid-run). */
  getMode?: (() => ApprovalMode) | undefined;
  /**
   * Whether the user trusts this workspace. Untrusted workspaces run at most
   * in "ask" mode and ignore project-scope allow rules. Defaults to true.
   */
  isTrusted?: boolean | undefined;
  /** Opt-in user hooks around tool calls (see createToolHooks); never set from project settings. */
  toolHooks?: ToolHooks | undefined;
  /** permissions.allowYolo. When false, mode "yolo" is enforced as "ask". Default: not capped. */
  allowYolo?: boolean | undefined;
  checks?:
    | {
        verifyOnFinish?: boolean | undefined;
        maxFixAttempts?: number | undefined;
        /** Check kinds run after an edit; defaults to ["typecheck", "test"]. */
        kinds?: string[] | undefined;
      }
    | undefined;
  routing?:
    | {
        fallback?: string[] | undefined;
        allowedProviders?: string[] | undefined;
        maxRetries?: number | undefined;
        maxTimeoutRetries?: number | undefined;
        retryBaseMs?: number | undefined;
        retryCapMs?: number | undefined;
        allowCrossProviderFallback?: boolean | undefined;
      }
    | undefined;
  /** Opt-in monotonic latency tracer. */
  perf?: PerfTrace | undefined;
  /**
   * Steering: messages the user typed while the run was working. Called after every tool batch;
   * what it returns is added as user messages in the same run. Return [] when there is nothing.
   */
  pendingUserMessages?: (() => string[]) | undefined;
  /** Wall-clock cap of the run in ms (settings.budget.maxMinutes). */
  maxWallClockMs?: number | null | undefined;
  /** Token cap of the run, input + output (settings.budget.maxTokens). */
  maxTokens?: number | null | undefined;
  /** Spend of subagents this run started; counted against the cost and token limits. */
  extraSpend?: (() => { tokens: number; costUsd: number }) | undefined;
  /** A person is watching and can answer a question (interactive app); headless and SDK runs stop instead. */
  canAskUser?: boolean | undefined;
  /** Model profile: auto picks by model size, small = reduced tools and compact prompt, full = off. */
  profile?: "auto" | "small" | "full" | undefined;
  /** Tool calls in flight at once in one parallel group (settings.tools.maxConcurrency). */
  toolConcurrency?: number | undefined;
  /** Largest tool result kept inline, in bytes (settings.tools.maxOutputBytes). */
  toolOutputMaxBytes?: number | undefined;
  /** When false, disables the deterministic greeting fast path even for pure greetings. */
  greetingFastPath?: boolean | undefined;
  onEvent?: ((event: RylowEvent) => void) | undefined;
  onApprovalRequest?: ((prompt: ToolApprovalPrompt) => Promise<ToolApprovalResponse>) | undefined;
}

export interface RunOutcome {
  status: RunStatus;
  exitCode: number;
  finalAnswer?: string | undefined;
  /** needs_input because the model's answer ends by asking the user something (not a limit). */
  askedUser?: boolean | undefined;
  turns: number;
  events: RylowEvent[];
}

export interface RunnerDeps {
  modelClient: ModelClient;
  getModelClient?: ((modelId: string) => ModelClient) | undefined;
  /** Resolves a fallback ref to full model info (caps, window, price) for routing.fallback. */
  resolveModel?: ((ref: string) => ModelInfo | undefined) | undefined;
  /** Fallback model refs (settings routing.fallback), used when the run's own routing sets none. */
  fallbackModels?: string[] | undefined;
  toolRegistry: ToolRegistry;
  sessionStore?: SessionStore | undefined;
  checkpointManager?: CheckpointManager | undefined;
  policyEngine?: PolicyEngine | undefined;
  /**
   * Summarizer for context compaction. Defaults to a real model call through
   * `modelClient` with the run's own model; pass one to use another model
   * (settings.model.summarize).
   */
  summarizer?: SummarizerFn | undefined;
  /** Subagent orchestrator handed to tools as ctx.orchestrator. */
  orchestrator?: Orchestrator | undefined;
  /** Recall index of this session; handed to tools as ctx.sessionIndex (the recall tool). */
  sessionIndex?: SqliteSessionIndex | undefined;
  /**
   * Ranked repository map for the system prompt (undefined for small repos).
   * Called at the start of the run and again each turn with `hints` (files touched so far,
   * the user's prompt, a token budget) so the ranking follows the work. The first build may
   * be slow; later calls should only re-rank what is already indexed.
   */
  repoMap?:
    | ((hints?: {
        workingSet: string[];
        query: string;
        maxTokens: number;
      }) => Promise<string | undefined>)
    | undefined;
  /** settings.context: window cap, compaction threshold, turns kept verbatim. */
  contextSettings?: ContextBudgeterSettings | undefined;
}
