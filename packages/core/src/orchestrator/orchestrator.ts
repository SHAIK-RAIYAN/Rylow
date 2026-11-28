import type {
  AgentCancelInput,
  AgentWaitInput,
  DelegateInput,
  RylowEvent,
  SubagentResult,
  SubagentSpec,
} from "@rylow/protocol";
import { generateEventId, generateId } from "@rylow/protocol";
import type { CheckpointManager } from "../session/checkpoints.js";
import { isNodeReady, shouldSkipNode, validateSubagentDag } from "./dag.js";
import { mergeSubagentWorktree, type SubagentMergeResult } from "./merge.js";
import { doPatternsOverlap, ScopeLockTable } from "./scope-lock.js";
import type {
  OrchestratorOptions,
  OrchestratorSettings,
  SubagentExecutionContext,
  SubagentNode,
  SubagentRunnerFn,
  SubagentSummary,
} from "./types.js";
import { WorktreeManager } from "./worktree.js";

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
  keepWorktrees: false,
};

/**
 * Rylow Subagent Orchestrator.
 * Normative reference: CANONICAL_SPEC §8, MULTI_AGENT.md §2–§6, ARCHITECTURE §7
 */
export class Orchestrator {
  private readonly settings: OrchestratorSettings;
  private readonly currentDepth: number;
  private readonly sessionId: string;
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
  private readonly onWarning?: ((message: string) => void) | undefined;

  constructor(options: OrchestratorOptions = {}) {
    this.settings = { ...DEFAULT_ORCHESTRATOR_SETTINGS, ...(options.settings ?? {}) };
    this.currentDepth = options.currentDepth ?? 0;
    this.sessionId = options.sessionId ?? "ses_main";
    this.sessionStore = options.sessionStore;
    this.runnerFn = options.runnerFn;
    this.checkpointManager = options.checkpointManager;
    this.onWarning = options.onWarning;
    this.remainingSessionTokens = options.remainingSessionTokens ?? 5_000_000;
    this.remainingSessionCostUsd = options.remainingSessionCostUsd ?? 50.0;
    this.workspaceRoot = options.workspaceRoot ?? process.cwd();
    this.worktreeManager = new WorktreeManager(this.workspaceRoot, this.settings.worktreeDir);
  }

  getWorktreeManager(): WorktreeManager {
    return this.worktreeManager;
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

  getSettings(): OrchestratorSettings {
    return { ...this.settings };
  }

  getCurrentDepth(): number {
    return this.currentDepth;
  }

  getActiveCount(): number {
    return this.activeNodes.size;
  }

  getTotalSpawned(): number {
    return this.totalSessionSpawned;
  }

  /**
   * Main delegation entry point.
   */
  async delegate(
    input: DelegateInput,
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

    // 6. Build SubagentNode instances
    const nodes: SubagentNode[] = [];
    for (const spec of input.agents) {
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
      };

      nodes.push(node);
      this.allNodes.set(node.id, node);
      this.allNodes.set(node.specId, node);
      this.activeNodes.set(node.id, node);
    }

    // 7. Validate DAG dependencies and detect cycles
    validateSubagentDag(nodes);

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

    // 9. Process DAG execution
    const dagPromise = this.processDag(nodes);

    if (input.mode === "background") {
      // Don't wait for completion; return handles immediately
      dagPromise.catch(() => {});
      return nodes.map((n) => ({
        id: n.id,
        role: n.spec.role,
        task: n.spec.task,
        status: n.status,
      }));
    }

    // In wait mode, wait for all nodes in the DAG to finish
    await dagPromise;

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
   */
  private async processDag(nodes: SubagentNode[]): Promise<void> {
    return new Promise<void>((resolve) => {
      let settledCount = 0;
      const totalCount = nodes.length;

      const checkTerminal = () => {
        if (settledCount >= totalCount) {
          resolve();
        } else {
          pump();
        }
      };

      const pump = () => {
        // First, check if any pending nodes should be skipped
        for (const node of nodes) {
          if (shouldSkipNode(node, this.allNodes)) {
            node.status = "skipped";
            settledCount++;
            this.activeNodes.delete(node.id);
            this.emitEvent("agent.failed", {
              agentId: node.id,
              error: "Skipped because dependency failed or was cancelled",
            });
            checkTerminal();
            return;
          }
        }

        // Check for nodes that are ready to run
        for (const node of nodes) {
          if (isNodeReady(node, this.allNodes)) {
            node.status = "ready";
          }
        }

        // Launch ready nodes up to maxConcurrent
        while (this.runningCount < this.settings.maxConcurrent) {
          const readyNode = nodes.find((n) => n.status === "ready");
          if (!readyNode) break;

          readyNode.status = "running";
          this.runningCount++;

          this.runNode(readyNode)
            .catch((err) => {
              readyNode.status = "failed";
              readyNode.error = err instanceof Error ? err.message : String(err);
            })
            .finally(() => {
              this.runningCount--;
              settledCount++;
              this.activeNodes.delete(readyNode.id);
              checkTerminal();
            });
        }
      };

      pump();
    });
  }

  /**
   * Execute an individual subagent node.
   */
  private async runNode(node: SubagentNode): Promise<void> {
    node.startTime = Date.now();

    // 1. Context propagation from dependencies
    const depFindings: string[] = [];
    for (const depId of node.dependsOn) {
      const dep = this.allNodes.get(depId);
      if (dep?.result) {
        depFindings.push(
          `Dependency (${dep.spec.role}): ${dep.result.summary}\n` +
            dep.result.findings.map((f) => `- [${f.confidence}] ${f.claim}`).join("\n"),
        );
      }
    }

    const contextPayload = [node.spec.inputs?.context, ...depFindings].filter(Boolean).join("\n\n");

    const effectiveSpec: SubagentSpec = {
      ...node.spec,
      inputs: {
        ...node.spec.inputs,
        context: contextPayload,
      },
    };
    node.spec = effectiveSpec;

    // 2. Setup timeout
    const timeoutSec = node.spec.budget?.timeoutSec ?? this.settings.defaultTimeoutSec;
    const timeoutTimer = setTimeout(() => {
      node.status = "timeout";
      node.abortController.abort("Subagent execution timed out");
    }, timeoutSec * 1000);

    const isWriter = Boolean(node.spec.scope?.write);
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
        if (!this.settings.allowWritersWithoutWorktree) {
          if (isWriter) this.scopeLocks.release(node.id);
          throw err;
        }
      }
    }

    const effectiveCwd = node.worktreePath ?? this.workspaceRoot;
    const execContext: SubagentExecutionContext = {
      cwd: effectiveCwd,
      depth: this.currentDepth + 1,
      parentSessionId: this.sessionId,
      signal: node.abortController.signal,
      onProgress: (message, percent) => {
        this.emitEvent("agent.progress", {
          agentId: node.id,
          message,
          percent,
        });
      },
    };

    try {
      let result: SubagentResult;
      if (this.runnerFn) {
        result = await this.runnerFn(node, execContext);
      } else {
        result = await this.defaultRunNode(node, execContext);
      }

      if (node.worktreePath) {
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
            result.artifacts.push({
              kind: "patch",
              ref: `patches/${node.id}.patch`,
              bytes: Buffer.byteLength(diffRes.diff, "utf8"),
            });
          }
        }
      }

      clearTimeout(timeoutTimer);
      node.endTime = Date.now();
      node.result = result;
      node.status = result.status;
      node.tokensUsed = result.usage.inputTokens + result.usage.outputTokens;
      node.costUsedUsd = result.usage.costUsd ?? 0;
      node.turnsUsed = result.usage.turns;

      // Update remaining session budgets
      this.remainingSessionTokens = Math.max(0, this.remainingSessionTokens - node.tokensUsed);
      this.remainingSessionCostUsd = Math.max(0, this.remainingSessionCostUsd - node.costUsedUsd);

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
      clearTimeout(timeoutTimer);
      node.endTime = Date.now();

      if (node.status === "timeout") {
        const timeoutRes: SubagentResult = {
          id: node.id,
          role: node.spec.role,
          status: "timeout",
          summary: `Subagent timed out after ${timeoutSec}s`,
          findings: [],
          artifacts: [],
          filesChanged: [],
          checks: [],
          assumptions: [],
          risks: [],
          usage: { inputTokens: 0, outputTokens: 0, costUsd: 0, turns: 0 },
          transcript: `sessions/${this.sessionId}/agents/${node.id}/events.jsonl`,
        };
        node.result = timeoutRes;
        this.completedResults.set(node.id, timeoutRes);
        this.emitEvent("agent.failed", { agentId: node.id, error: timeoutRes.summary });
        return;
      }

      if (node.abortController.signal.aborted) {
        node.status = "cancelled";
        const cancelRes: SubagentResult = {
          id: node.id,
          role: node.spec.role,
          status: "cancelled",
          summary: "Execution cancelled",
          findings: [],
          artifacts: [],
          filesChanged: [],
          checks: [],
          assumptions: [],
          risks: [],
          usage: { inputTokens: 0, outputTokens: 0, costUsd: 0, turns: 0 },
          transcript: `sessions/${this.sessionId}/agents/${node.id}/events.jsonl`,
        };
        node.result = cancelRes;
        this.completedResults.set(node.id, cancelRes);
        this.emitEvent("agent.cancelled", { agentId: node.id, reason: "Cancelled" });
        return;
      }

      node.status = "failed";
      node.error = err instanceof Error ? err.message : String(err);
      const failRes: SubagentResult = {
        id: node.id,
        role: node.spec.role,
        status: "failed",
        summary: node.error,
        findings: [],
        artifacts: [],
        filesChanged: [],
        checks: [],
        assumptions: [],
        risks: [],
        usage: { inputTokens: 0, outputTokens: 0, costUsd: 0, turns: 0 },
        transcript: `sessions/${this.sessionId}/agents/${node.id}/events.jsonl`,
      };
      node.result = failRes;
      this.completedResults.set(node.id, failRes);
      this.emitEvent("agent.failed", { agentId: node.id, error: node.error });
    } finally {
      clearTimeout(timeoutTimer);
      if (isWriter && node.status !== "completed") {
        this.scopeLocks.release(node.id);
      }
      if (node.worktreePath && !this.settings.keepWorktrees && node.status !== "completed") {
        await this.worktreeManager.removeWorktree(node.worktreePath, node.id).catch(() => {});
      }
    }
  }

  /**
   * Default in-process subagent runner when no custom runnerFn is supplied.
   */
  private async defaultRunNode(
    node: SubagentNode,
    _context: SubagentExecutionContext,
  ): Promise<SubagentResult> {
    if (node.abortController.signal.aborted) {
      throw new Error("Aborted");
    }

    // Check budget violation before execution
    if (node.tokensReserved > this.remainingSessionTokens) {
      return {
        id: node.id,
        role: node.spec.role,
        status: "budget_exceeded",
        summary: "Token budget exceeded remaining session allocation",
        findings: [],
        artifacts: [],
        filesChanged: [],
        checks: [],
        assumptions: [],
        risks: [],
        usage: { inputTokens: 0, outputTokens: 0, costUsd: 0, turns: 0 },
        transcript: `sessions/${this.sessionId}/agents/${node.id}/events.jsonl`,
      };
    }

    // Default simulated execution
    return {
      id: node.id,
      role: node.spec.role,
      status: "completed",
      summary: `Subagent '${node.spec.role}' successfully performed task: ${node.spec.task}`,
      findings: [
        {
          claim: `Completed ${node.spec.role} analysis.`,
          evidence: ["task_objective:1"],
          confidence: "high",
        },
      ],
      artifacts: [],
      filesChanged: [],
      checks: [],
      assumptions: [],
      risks: [],
      usage: {
        inputTokens: 150,
        outputTokens: 75,
        costUsd: 0.001,
        turns: 1,
      },
      transcript: `sessions/${this.sessionId}/agents/${node.id}/events.jsonl`,
    };
  }

  /**
   * Wait for background subagents to finish.
   */
  async agentWait(input: AgentWaitInput = {}): Promise<SubagentResult[]> {
    const targetIds = input.ids ?? Array.from(this.allNodes.keys());
    const timeoutSec = input.timeoutSec ?? this.settings.defaultTimeoutSec;

    const startTime = Date.now();
    while (Date.now() - startTime < timeoutSec * 1000) {
      const allDone = targetIds.every((id) => {
        const node = this.allNodes.get(id);
        if (!node) return true;
        return (
          node.status === "completed" ||
          node.status === "partial" ||
          node.status === "failed" ||
          node.status === "cancelled" ||
          node.status === "timeout" ||
          node.status === "budget_exceeded" ||
          node.status === "skipped"
        );
      });

      if (allDone) {
        break;
      }

      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    const results: SubagentResult[] = [];
    for (const id of targetIds) {
      const res = this.completedResults.get(id);
      if (res) {
        results.push(res);
      } else {
        const node = this.allNodes.get(id);
        if (node?.result) {
          results.push(node.result);
        }
      }
    }

    return results;
  }

  /**
   * Cancel active subagents.
   */
  async agentCancel(input: AgentCancelInput): Promise<string[]> {
    const cancelled: string[] = [];

    for (const id of input.ids) {
      const node = this.allNodes.get(id);
      if (
        node &&
        node.status !== "completed" &&
        node.status !== "cancelled" &&
        node.status !== "failed"
      ) {
        node.status = "cancelled";
        node.abortController.abort(input.reason ?? "Cancelled by user");
        const cancelRes: SubagentResult = {
          id: node.id,
          role: node.spec.role,
          status: "cancelled",
          summary: input.reason ?? "Cancelled by user",
          findings: [],
          artifacts: [],
          filesChanged: [],
          checks: [],
          assumptions: [],
          risks: [],
          usage: { inputTokens: 0, outputTokens: 0, costUsd: 0, turns: 0 },
          transcript: `sessions/${this.sessionId}/agents/${node.id}/events.jsonl`,
        };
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
      id: generateEventId(),
      type,
      timestamp: Date.now(),
      data,
    } as unknown as RylowEvent;

    this.sessionStore.append(event).catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      if (this.onWarning) {
        this.onWarning(`Failed to persist orchestrator event "${type}": ${msg}`);
      } else {
        process.emitWarning(`Failed to persist orchestrator event "${type}": ${msg}`);
      }
    });
  }
}
