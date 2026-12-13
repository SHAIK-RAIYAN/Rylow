import type { SubagentResult, SubagentSpec } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import {
  createOrchestratorTools,
  DEFAULT_ORCHESTRATOR_SETTINGS,
  Orchestrator,
} from "../src/orchestrator/index.js";

describe("Orchestrator (M4-T01)", () => {
  it("fails loudly with ORCHESTRATOR_NO_RUNNER when no runner is configured (P11-T01)", async () => {
    const orchestrator = new Orchestrator();
    const [res] = (await orchestrator.delegate({
      agents: [
        {
          role: "explore",
          task: "Explore the module layout.",
          inputs: { files: [], ledgerSlice: ["objective"] },
          dependsOn: [],
          scope: { write: false, files: [], worktree: false, network: false },
          budget: {},
          successCriteria: "done",
          output: "findings",
        },
      ],
      mode: "wait",
    })) as SubagentResult[];
    expect(res?.status).toBe("failed");
    expect(res?.summary).toContain("No subagent runner configured");
    expect(res?.usage.inputTokens).toBe(0);
    expect(res?.findings).toEqual([]);
  });

  it("initializes with canonical defaults", () => {
    const orchestrator = new Orchestrator();
    const settings = orchestrator.getSettings();

    expect(settings).toEqual(DEFAULT_ORCHESTRATOR_SETTINGS);
    expect(settings.enabled).toBe(true);
    expect(settings.maxConcurrent).toBe(3);
    expect(settings.maxDepth).toBe(1);
    expect(settings.maxPerTask).toBe(6);
    expect(settings.maxPerSession).toBe(30);
    expect(settings.defaultTokenShare).toBe(0.2);
    expect(settings.defaultTimeoutSec).toBe(900);
    expect(settings.allowWritersWithoutWorktree).toBe(false);
  });

  describe("Limits and policy enforcement", () => {
    it("rejects delegation when agents.enabled is false", async () => {
      const orchestrator = new Orchestrator({ settings: { enabled: false } });

      await expect(
        orchestrator.delegate({
          agents: [{ role: "explore", task: "Analyze auth flow in repository." }],
        }),
      ).rejects.toThrow("POLICY_DENIED: Multi-agent orchestration is disabled");
    });

    it("enforces depth limit: subagents at maxDepth cannot delegate", async () => {
      const subagentOrchestrator = new Orchestrator({
        currentDepth: 1, // Subagent depth
        settings: { maxDepth: 1 },
      });

      await expect(
        subagentOrchestrator.delegate({
          agents: [{ role: "explore", task: "Nested delegation attempt." }],
        }),
      ).rejects.toThrow("POLICY_DENIED: Depth limit reached (1 >= 1). Subagents cannot delegate.");
    });

    it("enforces maxPerTask limit", async () => {
      const orchestrator = new Orchestrator({ settings: { maxPerTask: 2 } });

      const specs: SubagentSpec[] = [
        { role: "explore", task: "Task 1: explore core module." },
        { role: "explore", task: "Task 2: explore tools module." },
        { role: "explore", task: "Task 3: explore cli module." },
      ];

      await expect(orchestrator.delegate({ agents: specs })).rejects.toThrow(
        "POLICY_DENIED: Task limit reached. Maximum 2 subagents per task",
      );
    });

    it("enforces maxPerSession lifetime limit", async () => {
      const orchestrator = new Orchestrator({ settings: { maxPerSession: 2 } });

      // First call spawns 2
      await orchestrator.delegate({
        agents: [
          { role: "explore", task: "Task 1: check files." },
          { role: "explore", task: "Task 2: check logs." },
        ],
      });

      // Second call tries to spawn 1 more, exceeding session cap
      await expect(
        orchestrator.delegate({
          agents: [{ role: "explore", task: "Task 3: check config." }],
        }),
      ).rejects.toThrow("POLICY_DENIED: Session limit reached. Maximum 2 subagents per session");
    });

    it("rejects writer subagent without worktree isolation", async () => {
      const orchestrator = new Orchestrator({
        settings: { allowWritersWithoutWorktree: false },
      });

      await expect(
        orchestrator.delegate({
          agents: [
            {
              role: "implement",
              task: "Modify component styles.",
              scope: { write: true, worktree: false },
            },
          ],
        }),
      ).rejects.toThrow(
        "POLICY_DENIED: Writer subagent 'implement' requires git worktree isolation",
      );
    });

    it("detects conflicting write scopes between concurrent writers", async () => {
      const orchestrator = new Orchestrator({
        settings: { allowWritersWithoutWorktree: true },
      });

      await expect(
        orchestrator.delegate({
          agents: [
            {
              role: "implement",
              task: "Refactor core modules.",
              scope: { write: true, files: ["src/index.ts", "src/auth.ts"] },
            },
            {
              role: "implement",
              task: "Update authentication.",
              scope: { write: true, files: ["src/auth.ts"] },
            },
          ],
        }),
      ).rejects.toThrow("POLICY_DENIED: Conflicting write scopes detected");
    });
  });

  describe("DAG execution and concurrency", () => {
    it("detects cyclic dependencies in subagent DAG", async () => {
      const orchestrator = new Orchestrator();

      await expect(
        orchestrator.delegate({
          agents: [
            {
              id: "agent_a",
              role: "explore",
              task: "Explore component A.",
              dependsOn: ["agent_b"],
            },
            {
              id: "agent_b",
              role: "explore",
              task: "Explore component B.",
              dependsOn: ["agent_a"],
            },
          ],
        }),
      ).rejects.toThrow("Cyclic dependency detected in subagents DAG");
    });

    it("rejects unknown dependency IDs", async () => {
      const orchestrator = new Orchestrator();

      await expect(
        orchestrator.delegate({
          agents: [
            { id: "agent_a", role: "explore", task: "Explore module.", dependsOn: ["agent_ghost"] },
          ],
        }),
      ).rejects.toThrow("Subagent 'agent_a' depends on unknown subagent 'agent_ghost'");
    });

    it("executes DAG in topological order and propagates dependency context", async () => {
      const executedOrder: string[] = [];
      const receivedContexts = new Map<string, string>();

      const orchestrator = new Orchestrator({
        runnerFn: async (node) => {
          executedOrder.push(node.specId);
          receivedContexts.set(node.specId, node.spec.inputs?.context ?? "");
          return {
            id: node.id,
            role: node.spec.role,
            status: "completed",
            summary: `Summary from ${node.specId}`,
            findings: [
              { claim: `Finding from ${node.specId}`, evidence: ["line:1"], confidence: "high" },
            ],
            artifacts: [],
            filesChanged: [],
            checks: [],
            assumptions: [],
            risks: [],
            usage: { inputTokens: 100, outputTokens: 50, costUsd: 0.001, turns: 1 },
            transcript: `events-${node.id}.jsonl`,
          };
        },
      });

      const results = (await orchestrator.delegate({
        agents: [
          { id: "phase_1", role: "explore", task: "Phase 1: discover symbols." },
          {
            id: "phase_2",
            role: "review",
            task: "Phase 2: review discovered symbols.",
            dependsOn: ["phase_1"],
          },
        ],
      })) as SubagentResult[];

      expect(results.length).toBe(2);
      expect(executedOrder).toEqual(["phase_1", "phase_2"]);
      expect(results[0]?.status).toBe("completed");
      expect(results[1]?.status).toBe("completed");

      // Verify phase_2 received phase_1's summary and findings
      const phase2Context = receivedContexts.get("phase_2") ?? "";
      expect(phase2Context).toContain("Summary from phase_1");
      expect(phase2Context).toContain("Finding from phase_1");
    });

    it("enforces maxConcurrent: executes at most maxConcurrent subagents simultaneously", async () => {
      let currentRunning = 0;
      let peakRunning = 0;

      const orchestrator = new Orchestrator({
        settings: { maxConcurrent: 2 },
        runnerFn: async (node) => {
          currentRunning++;
          peakRunning = Math.max(peakRunning, currentRunning);
          await new Promise((resolve) => setTimeout(resolve, 30));
          currentRunning--;
          return {
            id: node.id,
            role: node.spec.role,
            status: "completed",
            summary: "Done",
            findings: [],
            artifacts: [],
            filesChanged: [],
            checks: [],
            assumptions: [],
            risks: [],
            usage: { inputTokens: 50, outputTokens: 25, costUsd: 0.0005, turns: 1 },
            transcript: "transcript.jsonl",
          };
        },
      });

      const results = await orchestrator.delegate({
        agents: [
          { id: "a1", role: "explore", task: "Task 1" },
          { id: "a2", role: "explore", task: "Task 2" },
          { id: "a3", role: "explore", task: "Task 3" },
          { id: "a4", role: "explore", task: "Task 4" },
        ],
      });

      expect(results.length).toBe(4);
      expect(peakRunning).toBeLessThanOrEqual(2);
    });

    it("skips dependent subagents when a dependency fails", async () => {
      const orchestrator = new Orchestrator({
        runnerFn: async (node) => {
          if (node.specId === "dep_fail") {
            throw new Error("Compilation failure in upstream subagent");
          }
          return {
            id: node.id,
            role: node.spec.role,
            status: "completed",
            summary: "Succeeded",
            findings: [],
            artifacts: [],
            filesChanged: [],
            checks: [],
            assumptions: [],
            risks: [],
            usage: { inputTokens: 10, outputTokens: 10, costUsd: 0, turns: 1 },
            transcript: "transcript.jsonl",
          };
        },
      });

      const results = (await orchestrator.delegate({
        agents: [
          { id: "dep_fail", role: "test", task: "Run test suite." },
          { id: "dependent", role: "review", task: "Review results.", dependsOn: ["dep_fail"] },
        ],
      })) as SubagentResult[];

      expect(results[0]?.status).toBe("failed");
      expect(results[1]?.status).toBe("skipped");
    });
  });

  describe("Background execution, agent_wait, and agent_cancel", () => {
    it("supports mode: 'background' returning handles and waits via agent_wait", async () => {
      const orchestrator = new Orchestrator({
        runnerFn: async (node) => {
          await new Promise((resolve) => setTimeout(resolve, 40));
          return {
            id: node.id,
            role: node.spec.role,
            status: "completed",
            summary: "Background task completed",
            findings: [],
            artifacts: [],
            filesChanged: [],
            checks: [],
            assumptions: [],
            risks: [],
            usage: { inputTokens: 80, outputTokens: 40, costUsd: 0.001, turns: 1 },
            transcript: "transcript.jsonl",
          };
        },
      });

      const handles = (await orchestrator.delegate({
        agents: [{ id: "bg_1", role: "explore", task: "Async codebase exploration." }],
        mode: "background",
      })) as Array<{ id: string; role: string; task: string; status: string }>;

      expect(handles.length).toBe(1);
      const handle = handles[0];
      expect(handle).toBeDefined();
      expect(handle?.id).toBeDefined();

      const results = await orchestrator.agentWait({ ids: [handle?.id ?? ""] });
      expect(results.length).toBe(1);
      expect(results[0]?.status).toBe("completed");
      expect(results[0]?.summary).toBe("Background task completed");
    });

    it("cancels running subagent via agent_cancel", async () => {
      const orchestrator = new Orchestrator({
        runnerFn: async (node, ctx) => {
          await new Promise((resolve, reject) => {
            const timer = setTimeout(resolve, 500);
            ctx.signal.addEventListener("abort", () => {
              clearTimeout(timer);
              reject(new Error("Cancelled"));
            });
          });
          return {
            id: node.id,
            role: node.spec.role,
            status: "completed",
            summary: "Done",
            findings: [],
            artifacts: [],
            filesChanged: [],
            checks: [],
            assumptions: [],
            risks: [],
            usage: { inputTokens: 0, outputTokens: 0, costUsd: 0, turns: 0 },
            transcript: "transcript.jsonl",
          };
        },
      });

      const handles = (await orchestrator.delegate({
        agents: [{ id: "to_cancel", role: "explore", task: "Long running exploration." }],
        mode: "background",
      })) as Array<{ id: string; role: string }>;

      const targetId = handles[0]?.id ?? "";
      const cancelled = await orchestrator.agentCancel({ ids: [targetId], reason: "User abort" });
      expect(cancelled).toContain(targetId);

      const results = await orchestrator.agentWait({ ids: [targetId] });
      expect(results[0]?.status).toBe("cancelled");
    });
  });

  describe("Canonical tool definitions", () => {
    it("creates delegate, agent_wait, and agent_cancel as registrable tools with correct risk (P11-T03)", () => {
      const orchestrator = new Orchestrator();
      const tools = createOrchestratorTools(orchestrator);

      expect(tools.map((t) => t.contract.name)).toEqual(["delegate", "agent_wait", "agent_cancel"]);
      expect(tools.map((t) => typeof t.execute)).toEqual(["function", "function", "function"]);
      expect(tools[1]?.contract.risk).toBe("R0");
      expect(tools[2]?.contract.risk).toBe("R0");

      const delegate = tools[0]?.contract;
      const reader = { agents: [{ role: "explore", task: "Read the code carefully." }] };
      const writer = {
        agents: [
          { role: "explore", task: "Read the code carefully." },
          {
            role: "implement",
            task: "Edit the files carefully.",
            scope: { write: true, files: ["a.ts"], worktree: true },
          },
        ],
      };
      expect(delegate?.riskOf?.(reader, { workspaceRoot: "." })).toBe("R0");
      expect(delegate?.riskOf?.(writer, { workspaceRoot: "." })).toBe("R1");
      // Unvalidated garbage is never treated as read-only.
      expect(delegate?.riskOf?.({ agents: "x" }, { workspaceRoot: "." })).toBe("R1");
      expect(delegate?.description).toContain("verify");
      expect(delegate?.description).toContain("scope.files");
    });
  });
});
