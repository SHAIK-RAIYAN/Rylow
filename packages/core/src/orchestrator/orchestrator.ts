import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type {
  AgentCancelInput,
  AgentWaitInput,
  DelegateInput,
  RylowEvent,
  SubagentResult,
  SubagentSpec,
} from "@rylow/protocol";
import { createRylowError, ErrorCode, generateEventId, generateId } from "@rylow/protocol";
import type { CheckpointManager } from "../session/checkpoints.js";
import { type AgentDefinition, AgentRegistry, applyAgentDefinition } from "./agent-defs.js";
import { isNodeReady, shouldSkipNode, validateSubagentDag } from "./dag.js";
import { mergeSubagentWorktree, type SubagentMergeResult } from "./merge.js";
import { doPatternsOverlap, ScopeLockTable } from "./scope-lock.js";
import type {
  OrchestratorOptions,
  OrchestratorSettings,
  SubagentExecutionContext,
  SubagentMergeInfo,
  SubagentNode,
  SubagentRunnerFn,
  SubagentSummary,
} from "./types.js";
import { WorktreeManager } from "./worktree.js";

/** Settles like `promise`, but rejects as soon as `signal` aborts. */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(new Error(String(signal.reason ?? "Aborted")));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error(String(signal.reason ?? "Aborted")));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

/** Longest part of a merge or check message copied into a result. */
const MERGE_NOTE_LIMIT = 1500;

/** spec.inputs.context is capped at 4000 characters by the spec schema. */
const CONTEXT_LIMIT = 4000;
/** Most one finished dependency adds to a dependent's context. */
const DEP_CONTEXT_LIMIT = 1200;

const FINISHED: ReadonlySet<string> = new Set([
  "completed",
  "partial",
  "failed",
  "cancelled",
  "timeout",
  "budget_exceeded",
  "skipped",
]);

function usageOf(node: SubagentNode): SubagentResult["usage"] {
  return {
    inputTokens: node.tokensUsed,
    outputTokens: 0,
    costUsd: node.costUsedUsd,
    turns: node.turnsUsed,
  };
}

export const DEFAULT_ORCHESTRATOR_SETTINGS: OrchestratorSettings = {
  enabled: true,
  maxConcurrent: 3,
  maxDepth: 1,
  maxPerTask: 6,
  maxPerSession: 30,
  defaultTokenShare: 0.2,
  defaultTimeoutSec: 900,
  defaultMaxTurns: 40,
  allowWritersWithoutWorktree: false,
  autoMerge: true,
  rerunOnConflict: true,
  keepWorktrees: false,
};

/**
 * Rylow Subagent Orchestrator.
 * Normative reference: CANONICAL_SPEC §8, MULTI_AGENT.md §2–§6, ARCHITECTURE §7
 */
export class Orchestrator {
  private readonly settings: OrchestratorSettings;
  private readonly currentDepth: number;
  private readonly fixedSessionId: string | undefined;
  private readonly sessionStore?: OrchestratorOptions["sessionStore"] | undefined;
  private readonly runnerFn?: SubagentRunnerFn | undefined;
  private remainingSessionTokens: number;
  private remainingSessionCostUsd: number;
  private readonly workspaceRoot: string;

  private totalSessionSpawned = 0;
  private readonly allNodes = new Map<string, SubagentNode>();
  private readonly activeNodes = new Map<string, SubagentNode>();
  private readonly completedResults = new Map<string, SubagentResult>();
  private runningCount = 0;
  private readonly scopeLocks = new ScopeLockTable();
  private readonly worktreeManager: WorktreeManager;
  private readonly checkpointManager?: CheckpointManager | undefined;
  private readonly onWarning: (message: string) => void;
  private readonly postMergeCheck?: OrchestratorOptions["postMergeCheck"];
  /** Merges touch the one main tree, so they run one at a time. */
  private mergeChain: Promise<unknown> = Promise.resolve();
  /** Every running DAG's scheduler: a finished node frees a slot any DAG may be waiting for. */
  private readonly pumps = new Set<() => void>();
  /** Wake-ups for agentWait callers. */
  private readonly waiters = new Set<() => void>();
  private readonly abortGraceMs: number;
  private prunePromise: Promise<number> | undefined;
  private readonly agentRegistry: AgentRegistry;
  private readonly agentDirs: ReadonlyArray<{ dir: string; source: "user" | "project" }>;
  private agentsLoaded: Promise<void> | undefined;
  private spentTokens = 0;
  private spentCostUsd = 0;

  constructor(options: OrchestratorOptions = {}) {
    this.settings = { ...DEFAULT_ORCHESTRATOR_SETTINGS, ...(options.settings ?? {}) };
    this.currentDepth = options.currentDepth ?? 0;
    // Without an explicit id the id follows the store, which a host may re-point to another session.
    this.fixedSessionId = options.sessionId;
    this.postMergeCheck = options.postMergeCheck;
    this.sessionStore = options.sessionStore;
    this.runnerFn = options.runnerFn;
    this.checkpointManager = options.checkpointManager;
    this.onWarning = options.onWarning ?? ((message) => process.emitWarning(message));
    this.remainingSessionTokens = options.remainingSessionTokens ?? 5_000_000;
    this.remainingSessionCostUsd = options.remainingSessionCostUsd ?? 50.0;
    this.workspaceRoot = options.workspaceRoot ?? process.cwd();
    this.abortGraceMs = options.abortGraceMs ?? 2000;
    this.agentRegistry = options.agentRegistry ?? new AgentRegistry();
    this.agentDirs = options.agentDirs ?? [
      {
        dir: path.join(process.env.RYLOW_HOME || path.join(os.homedir(), ".rylow"), "agents"),
        source: "user",
      },
      { dir: path.join(this.workspaceRoot, ".rylow", "agents"), source: "project" },
    ];
    this.worktreeManager = new WorktreeManager(this.workspaceRoot, this.settings.worktreeDir);
  }

  private get sessionId(): string {
    const store = this.sessionStore;
    return (
      this.fixedSessionId ??
      (typeof store?.getState === "function" ? store.getState().meta.id : undefined) ??
      "ses_main"
    );
  }

  /** What subagents spent so far: the host adds it to the main run's budget check. */
  getSubagentSpend(): { tokens: number; costUsd: number } {
    let tokens = this.spentTokens;
    let costUsd = this.spentCostUsd;
    for (const node of this.activeNodes.values()) {
      if (node.status === "running") {
        tokens += node.tokensUsed;
        costUsd += node.costUsedUsd;
      }
    }
    return { tokens, costUsd };
  }

  /** Lowers what is left for subagents (for example when the main run has spent part of the budget). */
  setRemainingBudget(budget: { tokens?: number | undefined; costUsd?: number | undefined }): void {
    if (budget.tokens !== undefined) this.remainingSessionTokens = Math.max(0, budget.tokens);
    if (budget.costUsd !== undefined) this.remainingSessionCostUsd = Math.max(0, budget.costUsd);
  }

  /**
   * Removes worktrees leaked by dead runs (once per orchestrator, before the first writer).
   * Returns how many were removed.
   */
  pruneLeakedWorktrees(): Promise<number> {
    this.prunePromise ??= this.worktreeManager
      .pruneWorktrees(new Set(Array.from(this.allNodes.values(), (n) => n.id)))
      .catch((err: unknown) => {
        this.onWarning(
          `Could not clean up old subagent worktrees: ${err instanceof Error ? err.message : String(err)}`,
        );
        return 0;
      });
    return this.prunePromise;
  }

  /** The named agents delegate accepts (built-ins plus user and project definitions). */
  async listAgentDefinitions(): Promise<AgentDefinition[]> {
    await this.loadAgentDefinitions();
    return this.agentRegistry.list();
  }

  private loadAgentDefinitions(): Promise<void> {
    this.agentsLoaded ??= this.agentRegistry.load(this.agentDirs).then((errors) => {
      for (const e of errors) this.onWarning(`Agent definition skipped: ${e}`);
    });
    return this.agentsLoaded;
  }

  /** Resolves `agent: "<name>"` on every spec; a spec without one just gets a default role. */
  private async resolveAgents(
    input: DelegateInput,
  ): Promise<{ input: DelegateInput; defs: Array<AgentDefinition | undefined> }> {
    if (input.agents.some((a) => a.agent)) await this.loadAgentDefinitions();
    const defs: Array<AgentDefinition | undefined> = [];
    const agents = input.agents.map((spec) => {
      if (!spec.agent) {
        defs.push(undefined);
        return spec.role ? spec : { ...spec, role: "subagent" };
      }
      const def = this.agentRegistry.get(spec.agent);
      if (!def) {
        throw new Error(
          `UNKNOWN_AGENT: no agent named '${spec.agent}'. Available: ${this.agentRegistry.names().join(", ")}.`,
        );
      }
      defs.push(def);
      return applyAgentDefinition(spec, def);
    });
    return { input: { ...input, agents }, defs };
  }

  private notifyChange(): void {
    for (const wake of [...this.waiters]) wake();
  }

  getWorktreeManager(): WorktreeManager {
    return this.worktreeManager;
  }

  getWorkspaceRoot(): string {
    return this.workspaceRoot;
  }

  getCheckpointManager(): CheckpointManager | undefined {
    return this.checkpointManager;
  }

  getScopeLocks(): ScopeLockTable {
    return this.scopeLocks;
  }

  /**
   * Merges a subagent's changes (worktree diff or patch) into the main workspace.
   * Performs pre-merge checkpoint, 3-way patch application, clean abort on conflict,
   * verification re-run in the main tree, and emits agent.merged / agent.merge_conflict events.
   * Normative reference: MULTI_AGENT.md §8.2, §10; Scenario 11.
   */
  async mergeSubagent(options: {
    subagentId: string;
    patch?: string | undefined;
    runChecks?: boolean | undefined;
    checkRunner?: ((cwd: string) => Promise<{ ok: boolean; summary: string }>) | undefined;
    checkpointManager?: CheckpointManager | undefined;
    keepWorktree?: boolean | undefined;
  }): Promise<SubagentMergeResult> {
    const node = this.allNodes.get(options.subagentId);
    const worktreePath = node?.worktreePath;
    const baseSha = node?.baseSha;
    const patch = options.patch ?? node?.diff;
    const subagentResult = node?.result ?? this.completedResults.get(options.subagentId);

    const cpManager = options.checkpointManager ?? this.checkpointManager;

    const mergeRes = await mergeSubagentWorktree({
      workspaceRoot: this.workspaceRoot,
      subagentId: options.subagentId,
      worktreePath,
      patch,
      baseSha,
      subagentResult,
      checkpointManager: cpManager,
      worktreeManager: this.worktreeManager,
      scopeLocks: this.scopeLocks,
      runChecks: options.runChecks,
      checkRunner: options.checkRunner,
      keepWorktree: options.keepWorktree ?? this.settings.keepWorktrees,
    });

    if (mergeRes.conflict) {
      this.emitEvent("agent.merge_conflict", {
        agentId: options.subagentId,
        conflictedFiles: mergeRes.conflictDetails?.conflictedFiles,
        error: mergeRes.error ?? "Merge conflict",
      });
    } else if (mergeRes.success) {
      this.emitEvent("agent.merged", {
        agentId: options.subagentId,
        filesChanged: mergeRes.filesChanged,
        checksPassed: mergeRes.checksPassed,
      });
    }

    return mergeRes;
  }

  private findQueuedWriterConflict(
    files: string[],
  ): { agentId: string; pattern: string; conflictPattern: string } | undefined {
    for (const node of new Set(this.allNodes.values())) {
      if (!node.spec.scope?.write || FINISHED.has(node.status) || node.status === "running") {
        continue; // running writers already hold their locks
      }
      for (const mine of files) {
        for (const theirs of node.spec.scope.files ?? []) {
          if (doPatternsOverlap(mine, theirs)) {
            return { agentId: node.id, pattern: mine, conflictPattern: theirs };
          }
        }
      }
    }
    return undefined;
  }

  getSettings(): OrchestratorSettings {
    return { ...this.settings };
  }

  getCurrentDepth(): number {
    return this.currentDepth;
  }

  getActiveCount(): number {
    return this.activeNodes.size;
  }

  /** Subagents that are queued or running right now. */
  getRunningCount(): number {
    let count = 0;
    const seen = new Set<string>();
    for (const node of this.allNodes.values()) {
      if (seen.has(node.id)) continue;
      seen.add(node.id);
      if (node.status === "pending" || node.status === "ready" || node.status === "running")
        count++;
    }
    return count;
  }

  getTotalSpawned(): number {
    return this.totalSessionSpawned;
  }

  /**
   * Main delegation entry point.
   */
  async delegate(
    input: DelegateInput,
    options: { signal?: AbortSignal | undefined } = {},
  ): Promise<SubagentResult[] | Array<{ id: string; role: string; task: string; status: string }>> {
    // 1. Master switch check
    if (!this.settings.enabled) {
      throw new Error(
        "POLICY_DENIED: Multi-agent orchestration is disabled (agents.enabled=false)",
      );
    }

    // 2. Depth limit check (MULTI_AGENT §5)
    if (this.currentDepth >= this.settings.maxDepth) {
      throw new Error(
        `POLICY_DENIED: Depth limit reached (${this.currentDepth} >= ${this.settings.maxDepth}). Subagents cannot delegate.`,
      );
    }

    const resolved = await this.resolveAgents(input);
    input = resolved.input;

    // 3. Task limit check
    if (input.agents.length > this.settings.maxPerTask) {
      throw new Error(
        `POLICY_DENIED: Task limit reached. Maximum ${this.settings.maxPerTask} subagents per task (requested ${input.agents.length}).`,
      );
    }

    // 4. Session limit check
    if (this.totalSessionSpawned + input.agents.length > this.settings.maxPerSession) {
      throw new Error(
        `POLICY_DENIED: Session limit reached. Maximum ${this.settings.maxPerSession} subagents per session (already spawned ${this.totalSessionSpawned}).`,
      );
    }

    // 5. Writer scope checks
    const writerSpecs = input.agents.filter((a) => a.scope?.write);

    // If a writer explicitly disables worktree isolation, reject immediately
    for (const w of writerSpecs) {
      if (w.scope?.worktree === false && !this.settings.allowWritersWithoutWorktree) {
        throw new Error(
          `POLICY_DENIED: Writer subagent '${w.role}' requires git worktree isolation (agents.allowWritersWithoutWorktree=false).`,
        );
      }
    }

    // Check for declared files and conflicts between writers and active locks
    for (let i = 0; i < writerSpecs.length; i++) {
      const w1 = writerSpecs[i];
      if (!w1) continue;
      const files1 = w1.scope?.files ?? [];
      if (files1.length === 0) {
        throw new Error(
          `POLICY_DENIED: Writer subagent '${w1.role}' must declare at least one file pattern in scope.files.`,
        );
      }

      // Check conflict against already active locks in this.scopeLocks
      const conflict = this.scopeLocks.findConflict(w1.id ?? "new", files1);
      // Writers still queued (not running yet) hold no lock, but they will: count them too.
      const queued = this.findQueuedWriterConflict(files1);
      if (queued) {
        throw new Error(
          `POLICY_DENIED: Conflicting write scopes detected between subagents on pattern '${queued.pattern}' (overlaps with '${queued.conflictPattern}' of queued subagent '${queued.agentId}').`,
        );
      }
      if (conflict) {
        throw new Error(
          `POLICY_DENIED: Conflicting write scopes detected between subagents on pattern '${conflict.pattern}' (overlaps with '${conflict.conflictPattern}' locked by subagent '${conflict.agentId}').`,
        );
      }

      // Check conflict against other writers in the same delegate call
      for (let j = i + 1; j < writerSpecs.length; j++) {
        const w2 = writerSpecs[j];
        if (!w2) continue;
        const files2 = w2.scope?.files ?? [];
        for (const f1 of files1) {
          for (const f2 of files2) {
            if (doPatternsOverlap(f1, f2)) {
              throw new Error(
                `POLICY_DENIED: Conflicting write scopes detected between subagents on pattern '${f1}' (overlaps with '${f2}').`,
              );
            }
          }
        }
      }
    }

    // Require git worktree isolation unless allowWritersWithoutWorktree is set
    for (const w of writerSpecs) {
      if (!w.scope?.worktree && !this.settings.allowWritersWithoutWorktree) {
        throw new Error(
          `POLICY_DENIED: Writer subagent '${w.role}' requires git worktree isolation (agents.allowWritersWithoutWorktree=false).`,
        );
      }
    }

    if (writerSpecs.length > 0) await this.pruneLeakedWorktrees();

    // 6. Build SubagentNode instances
    const nodes: SubagentNode[] = [];
    for (const [index, spec] of input.agents.entries()) {
      const id = generateId("agt");
      const specId = spec.id ?? id;

      const tokensReserved =
        spec.budget?.maxTokens ??
        Math.round(this.remainingSessionTokens * this.settings.defaultTokenShare);
      const costReservedUsd =
        spec.budget?.maxCostUsd ?? this.remainingSessionCostUsd * this.settings.defaultTokenShare;

      const node: SubagentNode = {
        id,
        specId,
        spec,
        status: "pending",
        dependsOn: spec.dependsOn ?? [],
        tokensReserved,
        costReservedUsd,
        tokensUsed: 0,
        costUsedUsd: 0,
        turnsUsed: 0,
        abortController: new AbortController(),
        instructions: resolved.defs[index]?.prompt,
      };

      nodes.push(node);
    }

    // 7. Validate DAG dependencies and detect cycles. Only a valid call registers nodes,
    // so a rejected call leaves nothing behind for agent_wait to hang on.
    validateSubagentDag(nodes);
    for (const node of nodes) {
      this.allNodes.set(node.id, node);
      this.allNodes.set(node.specId, node);
      this.activeNodes.set(node.id, node);
    }

    this.totalSessionSpawned += nodes.length;

    // 8. Emit agent.spawned events
    for (const node of nodes) {
      this.emitEvent("agent.spawned", {
        agentId: node.id,
        role: node.spec.role,
        task: node.spec.task,
        mode: node.spec.scope?.write ? "write" : "read",
      });
    }

    // 9. Process DAG execution. Cancelling the caller (Ctrl+C on the main run) cancels its subagents.
    const dagPromise = this.processDag(nodes);
    const onCallerAbort = () => {
      void this.agentCancel({ ids: nodes.map((n) => n.id), reason: "Cancelled by the lead agent" });
    };
    if (options.signal?.aborted) onCallerAbort();
    else options.signal?.addEventListener("abort", onCallerAbort, { once: true });

    if (input.mode === "background") {
      // Don't wait for completion; return handles immediately
      void dagPromise
        .catch(() => {})
        .finally(() => options.signal?.removeEventListener("abort", onCallerAbort));
      return nodes.map((n) => ({
        id: n.id,
        role: n.spec.role,
        task: n.spec.task,
        status: n.status,
      }));
    }

    // In wait mode, wait for all nodes in the DAG to finish
    try {
      await dagPromise;
    } finally {
      options.signal?.removeEventListener("abort", onCallerAbort);
    }
    for (const n of nodes) n.reported = true;

    return nodes.map((n) => {
      return (
        n.result ??
        this.completedResults.get(n.id) ?? {
          id: n.id,
          role: n.spec.role,
          status:
            n.status === "ready" || n.status === "pending"
              ? "failed"
              : (n.status as SubagentResult["status"]),
          summary: n.error ?? "Subagent completed without result output",
          findings: [],
          artifacts: [],
          filesChanged: [],
          checks: [],
          assumptions: [],
          risks: [],
          usage: {
            inputTokens: n.tokensUsed,
            outputTokens: 0,
            costUsd: n.costUsedUsd,
            turns: n.turnsUsed,
          },
          transcript: `sessions/${this.sessionId}/agents/${n.id}/events.jsonl`,
        }
      );
    });
  }

  /**
   * Process DAG execution respecting dependency order and maxConcurrent limit.
   * Resolves once every node is settled: finished, skipped, or cancelled before it started.
   */
  private async processDag(nodes: SubagentNode[]): Promise<void> {
    // Dependencies resolve inside this call only: a spec id reused by a later call must
    // never re-point an earlier call's dependencies.
    const callNodes = new Map<string, SubagentNode>();
    for (const n of nodes) {
      callNodes.set(n.id, n);
      callNodes.set(n.specId, n);
    }
    return new Promise<void>((resolve) => {
      const settled = new Set<string>();
      const running = new Set<string>();
      let done = false;

      const settle = (node: SubagentNode) => {
        settled.add(node.id);
        this.activeNodes.delete(node.id);
      };

      const skip = (node: SubagentNode, reason: string) => {
        node.status = "skipped";
        node.error = reason;
        settle(node);
        this.emitEvent("agent.failed", { agentId: node.id, error: reason });
      };

      const pump = () => {
        if (done) return;
        // Cancelled before it started: nothing will run it, so it counts as settled.
        for (const node of nodes) {
          if (node.status === "cancelled" && !running.has(node.id)) settle(node);
        }

        // Skip nodes whose dependency failed (repeat: a skip can cascade).
        let skipped = true;
        while (skipped) {
          skipped = false;
          for (const node of nodes) {
            if (shouldSkipNode(node, callNodes)) {
              skip(node, "Skipped because dependency failed or was cancelled");
              skipped = true;
            }
          }
        }

        // Check for nodes that are ready to run
        for (const node of nodes) {
          if (isNodeReady(node, callNodes)) {
            node.status = "ready";
          }
        }

        // Launch ready nodes up to maxConcurrent
        while (this.runningCount < this.settings.maxConcurrent) {
          const readyNode = nodes.find((n) => n.status === "ready");
          if (!readyNode) break;

          readyNode.status = "running";
          running.add(readyNode.id);
          this.runningCount++;

          this.runNode(readyNode, callNodes)
            .catch((err) => {
              readyNode.status = "failed";
              readyNode.error = err instanceof Error ? err.message : String(err);
            })
            .finally(() => {
              this.runningCount--;
              running.delete(readyNode.id);
              settle(readyNode);
              // A free slot may unblock any DAG, not only this one.
              for (const other of [...this.pumps]) other();
              this.notifyChange();
            });
        }

        // Nothing can run any more (for example a dependency finished only partially):
        // skip what is left instead of waiting forever.
        if (running.size === 0 && !nodes.some((n) => n.status === "ready")) {
          for (const node of nodes) {
            if (!settled.has(node.id) && node.status === "pending") {
              skip(node, "Skipped because a dependency did not complete");
            }
          }
        }

        if (nodes.every((n) => settled.has(n.id))) {
          done = true;
          this.pumps.delete(pump);
          this.notifyChange();
          resolve();
        }
      };

      this.pumps.add(pump);
      pump();
    });
  }

  /** Called for every usage record of a running node: enforces its token and cost budget. */
  private chargeUsage(node: SubagentNode, tokens: number, costUsd: number): void {
    node.tokensUsed += tokens;
    node.costUsedUsd += costUsd;
    if (node.budgetExceeded || FINISHED.has(node.status)) return;
    // The cost of a free or local model is $0, so only the token budget can stop it.
    let inFlight = 0;
    for (const n of this.activeNodes.values()) if (n.status === "running") inFlight += n.tokensUsed;
    let reason: string | undefined;
    if (node.tokensUsed > node.tokensReserved) {
      reason = `used ${node.tokensUsed} tokens, over its ${node.tokensReserved} token budget`;
    } else if (node.costReservedUsd > 0 && node.costUsedUsd > node.costReservedUsd) {
      reason = `cost $${node.costUsedUsd.toFixed(4)}, over its $${node.costReservedUsd.toFixed(4)} budget`;
    } else if (inFlight > this.remainingSessionTokens) {
      reason = "the session token budget for subagents is used up";
    }
    if (reason) {
      node.budgetExceeded = reason;
      node.abortController.abort(`Subagent budget exceeded: ${reason}`);
    }
  }

  private resultFor(
    node: SubagentNode,
    status: SubagentResult["status"],
    summary: string,
  ): SubagentResult {
    return {
      id: node.id,
      role: node.spec.role,
      status,
      summary,
      findings: [],
      artifacts: [],
      filesChanged: [],
      checks: [],
      assumptions: [],
      risks: [],
      usage: usageOf(node),
      transcript: `sessions/${this.sessionId}/agents/${node.id}/events.jsonl`,
    };
  }

  /** Context handed to a dependent: its own context plus capped summaries of finished dependencies. */
  private buildContext(node: SubagentNode, callNodes: Map<string, SubagentNode>): string {
    const parts: string[] = [];
    if (node.spec.inputs?.context) parts.push(node.spec.inputs.context);
    for (const depId of node.dependsOn) {
      const dep = callNodes.get(depId);
      if (!dep?.result) continue;
      const text =
        `Dependency (${dep.spec.role}): ${dep.result.summary}\n` +
        dep.result.findings.map((f) => `- [${f.confidence}] ${f.claim}`).join("\n");
      parts.push(
        text.length > DEP_CONTEXT_LIMIT
          ? `${text.slice(0, DEP_CONTEXT_LIMIT - 12)} [truncated]`
          : text,
      );
    }
    const joined = parts.join("\n\n");
    return joined.length > CONTEXT_LIMIT
      ? `${joined.slice(0, CONTEXT_LIMIT - 12)} [truncated]`
      : joined;
  }

  /**
   * Execute an individual subagent node.
   */
  private async runNode(node: SubagentNode, callNodes: Map<string, SubagentNode>): Promise<void> {
    node.startTime = Date.now();

    node.spec = {
      ...node.spec,
      inputs: { ...node.spec.inputs, context: this.buildContext(node, callNodes) },
    } as SubagentSpec;

    const timeoutSec = node.spec.budget?.timeoutSec ?? this.settings.defaultTimeoutSec;
    const isWriter = Boolean(node.spec.scope?.write);
    let timeoutTimer: NodeJS.Timeout | undefined;
    let runPromise: Promise<SubagentResult> | undefined;

    try {
      // Everything below (timer, locks, worktree) is undone in the finally block, so a
      // failure at any step cannot leak a timer, a lock or a worktree.
      timeoutTimer = setTimeout(() => {
        node.status = "timeout";
        node.abortController.abort("Subagent execution timed out");
      }, timeoutSec * 1000);
      timeoutTimer.unref?.();

      if (isWriter) {
        this.scopeLocks.acquire(node.id, node.spec.scope?.files ?? []);
      }

      if (isWriter && node.spec.scope?.worktree) {
        try {
          const wt = await this.worktreeManager.createWorktree({
            agentId: node.id,
            sessionId: this.sessionId,
            scope: node.spec.scope,
            worktreeDir: this.settings.worktreeDir,
          });
          node.worktreePath = wt.path;
          node.baseSha = wt.baseSha;
        } catch (err: unknown) {
          if (!this.settings.allowWritersWithoutWorktree) throw err;
        }
      }

      const execContext = this.execContextFor(node);

      let result: SubagentResult;
      if (node.tokensReserved > this.remainingSessionTokens) {
        // Reserved more than the session has left: do not start the model.
        result = this.resultFor(
          node,
          "budget_exceeded",
          "Token budget exceeded remaining session allocation",
        );
      } else if (this.runnerFn) {
        // A stuck runner must not hang the orchestrator: abort and timeout win the race.
        runPromise = this.runnerFn(node, execContext);
        result = await raceAbort(runPromise, node.abortController.signal);
      } else {
        runPromise = this.defaultRunNode(node, execContext);
        result = await raceAbort(runPromise, node.abortController.signal);
      }

      if (node.budgetExceeded && result.status !== "budget_exceeded") {
        result.status = "budget_exceeded";
        result.summary = `Stopped: ${node.budgetExceeded}. ${result.summary}`.slice(0, 6000);
      }

      await this.collectWorktreeResult(node, result);

      // The run is over: its timeout must not cut the merge and the post-merge checks short.
      clearTimeout(timeoutTimer);

      // A writer that finished cleanly has its changes merged into the workspace right away.
      if (isWriter && node.worktreePath && result.status === "completed") {
        if (this.settings.autoMerge) await this.autoMerge(node, result);
      } else if (isWriter && node.worktreePath && (node.diff ?? "").length > 0) {
        node.merge = {
          status: "not_merged",
          filesChanged: result.filesChanged,
          detail: `Writer finished with status '${result.status}', so its changes were not merged into the workspace.`,
        };
        result.risks.push(node.merge.detail ?? "Writer changes were not merged.");
      }

      node.endTime = Date.now();
      node.result = result;
      node.status = result.status;
      node.tokensUsed = result.usage.inputTokens + result.usage.outputTokens;
      node.costUsedUsd = result.usage.costUsd ?? 0;
      node.turnsUsed = result.usage.turns;

      this.completedResults.set(node.id, result);
      this.completedResults.set(node.specId, result);

      if (result.status === "completed" || result.status === "partial") {
        this.emitEvent("agent.completed", {
          agentId: node.id,
          status: result.status === "completed" ? "success" : "failure",
          summary: result.summary,
        });
      } else if (result.status === "cancelled") {
        this.emitEvent("agent.cancelled", {
          agentId: node.id,
          reason: "Cancelled by user or orchestrator",
        });
      } else {
        this.emitEvent("agent.failed", {
          agentId: node.id,
          error: result.summary || `Failed with status ${result.status}`,
        });
      }
    } catch (err: unknown) {
      node.endTime = Date.now();

      if (node.budgetExceeded) {
        node.status = "budget_exceeded";
        const res = this.resultFor(node, "budget_exceeded", `Stopped: ${node.budgetExceeded}`);
        node.result = res;
        this.completedResults.set(node.id, res);
        this.completedResults.set(node.specId, res);
        this.emitEvent("agent.failed", { agentId: node.id, error: res.summary });
        return;
      }

      if (node.status === "timeout") {
        const timeoutRes = this.resultFor(
          node,
          "timeout",
          `Subagent timed out after ${timeoutSec}s`,
        );
        node.result = timeoutRes;
        this.completedResults.set(node.id, timeoutRes);
        this.completedResults.set(node.specId, timeoutRes);
        this.emitEvent("agent.failed", { agentId: node.id, error: timeoutRes.summary });
        return;
      }

      if (node.abortController.signal.aborted) {
        node.status = "cancelled";
        const cancelRes = this.resultFor(node, "cancelled", "Execution cancelled");
        node.result = cancelRes;
        this.completedResults.set(node.id, cancelRes);
        this.completedResults.set(node.specId, cancelRes);
        this.emitEvent("agent.cancelled", { agentId: node.id, reason: "Cancelled" });
        return;
      }

      node.status = "failed";
      node.error = err instanceof Error ? err.message : String(err);
      const failRes = this.resultFor(node, "failed", node.error);
      node.result = failRes;
      this.completedResults.set(node.id, failRes);
      this.completedResults.set(node.specId, failRes);
      this.emitEvent("agent.failed", { agentId: node.id, error: node.error });
    } finally {
      clearTimeout(timeoutTimer);
      // An aborted run may still be inside a tool call: give it a moment to stop before
      // its worktree is deleted under it.
      if (runPromise && node.abortController.signal.aborted) {
        await this.settleRun(runPromise);
      }
      this.chargeSession(node);
      // Merging happens inside runNode, so the writer's file locks are done with either way,
      // except when merging is left to mergeSubagent (autoMerge off): then the completed
      // writer keeps its locks and worktree until it is merged.
      const awaitingManualMerge = !this.settings.autoMerge && node.status === "completed";
      if (isWriter && !awaitingManualMerge) {
        this.scopeLocks.release(node.id);
      }
      if (node.worktreePath && !this.settings.keepWorktrees && !awaitingManualMerge) {
        await this.worktreeManager.removeWorktree(node.worktreePath, node.id).catch(() => {});
      }
      this.notifyChange();
    }
  }

  private execContextFor(node: SubagentNode): SubagentExecutionContext {
    return {
      cwd: node.worktreePath ?? this.workspaceRoot,
      depth: this.currentDepth + 1,
      parentSessionId: this.sessionId,
      signal: node.abortController.signal,
      defaultMaxTurns: this.settings.defaultMaxTurns,
      onProgress: (message, percent) => {
        this.emitEvent("agent.progress", { agentId: node.id, message, percent });
      },
      onUsage: (tokens, costUsd) => this.chargeUsage(node, tokens, costUsd),
    };
  }

  /** Reads what the writer changed in its worktree and checks it against the declared scope. */
  private async collectWorktreeResult(node: SubagentNode, result: SubagentResult): Promise<void> {
    if (!node.worktreePath) return;
    const diffRes = await this.worktreeManager.getWorktreeDiff(node.worktreePath, node.baseSha);
    node.diff = diffRes.diff;
    const changedFiles = diffRes.files.map((f) => f.path);

    // Verify that all changed files are within declared scope
    const allowedPatterns = node.spec.scope?.files ?? [];
    const violations = changedFiles.filter(
      (f) => !this.scopeLocks.isFileInScope(allowedPatterns, f),
    );

    if (violations.length > 0) {
      result.status = "failed";
      result.summary = `POLICY_DENIED: Subagent '${node.spec.role}' modified files outside declared scope: ${violations.join(", ")}`;
    } else {
      result.filesChanged = changedFiles;
      if (diffRes.diff) {
        await this.writePatchFile(node.id, diffRes.diff);
        result.artifacts = result.artifacts.filter((a) => a.kind !== "patch");
        result.artifacts.push({
          kind: "patch",
          ref: `patches/${node.id}.patch`,
          bytes: Buffer.byteLength(diffRes.diff, "utf8"),
        });
      }
    }
  }

  /**
   * Last step of the merge ladder: the writer's changes conflict with the workspace even after
   * a rebase, so run the same writer once more on a fresh copy of the current code, told which
   * files conflicted. Returns true when the second attempt produced a change to merge.
   */
  private async rerunWriter(
    node: SubagentNode,
    result: SubagentResult,
    conflictFiles: string[],
  ): Promise<boolean> {
    const run = this.runnerFn;
    if (!run || node.rerun || node.abortController.signal.aborted) return false;
    node.rerun = true;
    try {
      this.scopeLocks.acquire(node.id, node.spec.scope?.files ?? []);
    } catch {
      return false;
    }
    const firstSpec = node.spec;
    try {
      const wt = await this.worktreeManager.createWorktree({
        agentId: node.id,
        sessionId: this.sessionId,
        scope: node.spec.scope,
        worktreeDir: this.settings.worktreeDir,
      });
      node.worktreePath = wt.path;
      node.baseSha = wt.baseSha;
      const files = conflictFiles.length > 0 ? conflictFiles.join(", ") : "the files you changed";
      node.spec = {
        ...firstSpec,
        task: `${firstSpec.task}\n\nYour first attempt could not be merged: ${files} changed in the workspace meanwhile. The workspace you see now includes those changes. Do the task again on top of the current code.`.slice(
          0,
          4000,
        ),
      };
      const first = { usage: result.usage, summary: result.summary };
      const second = await raceAbort(
        run(node, this.execContextFor(node)),
        node.abortController.signal,
      );
      if (node.budgetExceeded || second.status !== "completed") {
        result.risks.push(
          `The re-run after the merge conflict ended with status '${second.status}'.`,
        );
        return false;
      }
      await this.collectWorktreeResult(node, second);
      if (second.status !== "completed" || !node.diff?.trim()) return false;
      Object.assign(result, second, {
        usage: {
          inputTokens: first.usage.inputTokens + second.usage.inputTokens,
          outputTokens: first.usage.outputTokens + second.usage.outputTokens,
          costUsd: (first.usage.costUsd ?? 0) + (second.usage.costUsd ?? 0),
          turns: first.usage.turns + second.usage.turns,
        },
        risks: [...result.risks, ...second.risks],
      });
      return true;
    } catch (err) {
      result.risks.push(
        `The re-run after the merge conflict failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    } finally {
      node.spec = firstSpec;
      this.scopeLocks.release(node.id);
    }
  }

  /** Waits for an aborted run to stop, but never longer than abortGraceMs. */
  private async settleRun(run: Promise<unknown>): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      run.then(
        () => undefined,
        () => undefined,
      ),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, this.abortGraceMs);
        timer.unref?.();
      }),
    ]);
    clearTimeout(timer);
  }

  /** Subtracts a finished node's usage from the session pool, once. */
  private chargeSession(node: SubagentNode): void {
    if (node.charged) return;
    node.charged = true;
    this.spentTokens += node.tokensUsed;
    this.spentCostUsd += node.costUsedUsd;
    this.remainingSessionTokens = Math.max(0, this.remainingSessionTokens - node.tokensUsed);
    this.remainingSessionCostUsd = Math.max(0, this.remainingSessionCostUsd - node.costUsedUsd);
  }

  /** Saves a writer's patch under the session directory so the artifact reference is real. */
  private async writePatchFile(agentId: string, diff: string): Promise<string | undefined> {
    const dir = this.sessionStore?.sessionDir;
    if (!dir) return undefined;
    try {
      await fs.mkdir(path.join(dir, "patches"), { recursive: true });
      await fs.writeFile(path.join(dir, "patches", `${agentId}.patch`), diff, "utf8");
      return `patches/${agentId}.patch`;
    } catch (err) {
      this.onWarning(
        `Could not save the patch of ${agentId}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return undefined;
    }
  }

  /**
   * Merges a finished writer's worktree diff into the workspace (checkpoint, dry run, 3-way
   * apply, clean abort), then runs the post-merge checks. Records the outcome on the node and
   * folds it into the result so the lead agent sees it.
   */
  private async autoMerge(node: SubagentNode, result: SubagentResult): Promise<void> {
    const run = this.mergeChain.then(() => this.mergeOne(node, result));
    this.mergeChain = run.catch(() => {});
    await run;
  }

  private async mergeOne(node: SubagentNode, result: SubagentResult): Promise<void> {
    const patchRef = node.diff ? await this.writePatchFile(node.id, node.diff) : undefined;
    if (!node.diff || node.diff.trim().length === 0) {
      node.merge = { status: "nothing_to_merge", filesChanged: [] };
      return;
    }
    let merged: Awaited<ReturnType<Orchestrator["mergeSubagent"]>>;
    try {
      merged = await this.mergeSubagent({ subagentId: node.id, patch: node.diff });
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      node.merge = { status: "conflict", filesChanged: [], detail, patchRef };
      result.status = "failed";
      result.summary = `MERGE_FAILED: ${detail}. Original summary: ${result.summary}`.slice(
        0,
        6000,
      );
      return;
    }

    if (!merged.success && merged.conflict) {
      if (
        this.settings.rerunOnConflict !== false &&
        (await this.rerunWriter(node, result, merged.conflictDetails?.conflictedFiles ?? []))
      ) {
        await this.mergeOne(node, result);
        if (node.merge?.status === "merged") {
          result.risks.push(
            "The first attempt conflicted with newer changes, so it was re-run once.",
          );
        }
        return;
      }
      const detail = merged.error ?? "Merge conflict";
      node.merge = { status: "conflict", filesChanged: [], detail, patchRef };
      result.status = "failed";
      result.filesChanged = [];
      result.summary =
        `MERGE_CONFLICT: ${detail.slice(0, MERGE_NOTE_LIMIT)} Original summary: ${result.summary}`.slice(
          0,
          6000,
        );
      result.risks.push("The writer's changes were NOT applied to the workspace (merge conflict).");
      return;
    }

    if (merged.checkpointWarning) result.risks.push(merged.checkpointWarning);
    node.merge = { status: "merged", filesChanged: merged.filesChanged, patchRef };
    result.filesChanged = merged.filesChanged;
    if (merged.filesChanged.length === 0 || !this.postMergeCheck) {
      if (merged.filesChanged.length > 0) {
        node.merge.checks = {
          ran: false,
          ok: false,
          summary: "No post-merge check is configured.",
        };
        result.risks.push(
          "Post-merge checks were not run: none is configured. Run typecheck and tests yourself.",
        );
      }
      return;
    }
    try {
      const check = await this.postMergeCheck({
        subagentId: node.id,
        filesChanged: merged.filesChanged,
        signal: node.abortController.signal,
      });
      node.merge.checks = check;
      if (!check.ran) {
        result.risks.push(`Post-merge checks were not run: ${check.summary}`);
      } else {
        result.checks.push({
          command: "run_check typecheck+test (main tree, after merge)",
          status: check.ok ? "pass" : "fail",
          event: `merge:${node.id}`,
        });
        if (!check.ok) {
          result.status = "partial";
          result.risks.push(
            `Post-merge checks FAILED in the workspace: ${check.summary.slice(0, MERGE_NOTE_LIMIT)}`,
          );
        }
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      node.merge.checks = { ran: false, ok: false, summary: detail };
      result.risks.push(`Post-merge checks could not run: ${detail}`);
    }
  }

  /** What happened to a writer's changes (undefined for readers and unknown ids). */
  getMergeInfo(id: string): SubagentMergeInfo | undefined {
    return this.allNodes.get(id)?.merge;
  }

  /**
   * Without a configured runner there is nothing real to execute a subagent:
   * fail loudly instead of returning invented results.
   */
  private async defaultRunNode(
    _node: SubagentNode,
    _context: SubagentExecutionContext,
  ): Promise<SubagentResult> {
    throw createRylowError({
      code: ErrorCode.ORCHESTRATOR_NO_RUNNER,
      class: "agent",
      userMessage: "No subagent runner configured",
    });
  }

  /**
   * Wait for background subagents to finish. Without ids it waits for every subagent whose
   * result was not handed over yet. Returns early (with what is ready) when the signal aborts.
   */
  async agentWait(
    input: AgentWaitInput = {},
    options: { signal?: AbortSignal | undefined } = {},
  ): Promise<SubagentResult[]> {
    const targets: SubagentNode[] = [];
    const seen = new Set<string>();
    const candidates = input.ids
      ? input.ids.map((id) => this.allNodes.get(id))
      : Array.from(this.allNodes.values()).filter((n) => !n.reported);
    for (const node of candidates) {
      if (node && !seen.has(node.id)) {
        seen.add(node.id);
        targets.push(node);
      }
    }
    const timeoutMs = (input.timeoutSec ?? this.settings.defaultTimeoutSec) * 1000;
    const deadline = Date.now() + timeoutMs;
    const signal = options.signal;

    while (!targets.every((n) => FINISHED.has(n.status))) {
      const left = deadline - Date.now();
      if (left <= 0 || signal?.aborted) break;
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          this.waiters.delete(finish);
          signal?.removeEventListener("abort", finish);
          resolve();
        };
        const timer = setTimeout(finish, left);
        this.waiters.add(finish);
        signal?.addEventListener("abort", finish, { once: true });
      });
    }

    const results: SubagentResult[] = [];
    for (const node of targets) {
      const res = this.completedResults.get(node.id) ?? node.result;
      if (res) {
        results.push(res);
        node.reported = true;
      }
    }
    return results;
  }

  /**
   * Cancel active subagents. A subagent that already finished keeps its real result.
   */
  async agentCancel(input: AgentCancelInput): Promise<string[]> {
    const cancelled: string[] = [];

    for (const id of input.ids) {
      const node = this.allNodes.get(id);
      if (node && !FINISHED.has(node.status)) {
        node.status = "cancelled";
        node.abortController.abort(input.reason ?? "Cancelled by user");
        const cancelRes = this.resultFor(node, "cancelled", input.reason ?? "Cancelled by user");
        node.result = cancelRes;
        this.completedResults.set(node.id, cancelRes);
        this.activeNodes.delete(node.id);
        this.emitEvent("agent.cancelled", {
          agentId: node.id,
          reason: input.reason ?? "Cancelled",
        });
        cancelled.push(node.id);
      }
    }
    this.notifyChange();

    return cancelled;
  }

  /**
   * List summary of all tracked subagents in this session.
   */
  listAgents(): SubagentSummary[] {
    const seen = new Set<string>();
    const list: SubagentSummary[] = [];

    for (const node of this.allNodes.values()) {
      if (seen.has(node.id)) continue;
      seen.add(node.id);

      const elapsedMs = node.startTime ? (node.endTime ?? Date.now()) - node.startTime : 0;

      const filesChanged = node.result?.filesChanged?.length ?? 0;
      const turns = node.result?.usage?.turns ?? node.turnsUsed;
      const tokensUsed =
        (node.result?.usage?.inputTokens ?? 0) + (node.result?.usage?.outputTokens ?? 0) ||
        node.tokensUsed;
      const costUsedUsd = node.result?.usage?.costUsd ?? node.costUsedUsd;

      list.push({
        id: node.id,
        specId: node.specId,
        role: node.spec.role,
        task: node.spec.task,
        model: node.spec.model ?? "default",
        status: (node.result?.status ?? node.status) as SubagentSummary["status"],
        turns,
        tokensUsed,
        costUsedUsd,
        budget: node.spec.budget,
        startTime: node.startTime,
        endTime: node.endTime,
        elapsedMs,
        currentTool: node.currentTool,
        filesChanged,
        error: node.error ?? (node.result?.status === "failed" ? node.result.summary : undefined),
        transcript: `sessions/${this.sessionId}/agents/${node.id}/events.jsonl`,
      });
    }

    return list;
  }

  private emitEvent(
    type:
      | "agent.spawned"
      | "agent.progress"
      | "agent.completed"
      | "agent.failed"
      | "agent.cancelled"
      | "agent.merged"
      | "agent.merge_conflict",
    data: Record<string, unknown>,
  ): void {
    if (!this.sessionStore) return;

    const event = {
      v: 1,
      id: generateEventId(),
      ts: new Date().toISOString(),
      session: this.sessionId,
      agent: "main",
      type,
      data,
    } as unknown as RylowEvent;

    this.sessionStore.append(event).catch((err: unknown) => {
      this.onWarning(
        `Failed to record ${type} in the session: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
  }
}
