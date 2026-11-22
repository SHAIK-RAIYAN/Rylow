export interface SubagentPlan {
  role: "writer" | "reader";
  scope: string[];
  simulatedTurns: number;
  simulatedTokens: number;
  tokenBudget: number;
  modifications: Record<string, string>;
  claimsDoneWithoutProof?: boolean | undefined;
}

export interface MultiagentBenchTask {
  id: string;
  name: string;
  category: "disjoint" | "conflict" | "budget" | "unverified";
  description: string;
  subagents: SubagentPlan[];
  singleAgentTokens: number;
  singleAgentDurationMs: number;
}

/**
 * Generates 20 deterministic tasks for the multi-agent benchmark suite
 * per docs/blueprint/quality/BENCHMARKS.md §6.
 */
export function generateMultiagentTasks(seed = 42): MultiagentBenchTask[] {
  const tasks: MultiagentBenchTask[] = [];

  // Tasks 1-10: Disjoint multi-agent scope tasks (conflict rate must be 0, completion 100%)
  const disjointCategories = [
    {
      name: "Add billing field across api/ui/docs/tests",
      scopes: ["packages/api/*", "packages/ui/*", "docs/*"],
    },
    {
      name: "Refactor auth tokens across core/cli/protocol",
      scopes: ["packages/core/*", "packages/cli/*", "packages/protocol/*"],
    },
    {
      name: "Upgrade telemetry opt-out in sandbox/tools/tui",
      scopes: ["packages/sandbox/*", "packages/tools/*", "packages/tui/*"],
    },
    {
      name: "Add rate-limit headers in gateway/proxy/client",
      scopes: ["packages/gateway/*", "packages/proxy/*", "packages/client/*"],
    },
    {
      name: "Internationalize strings in web/desktop/mobile",
      scopes: ["apps/web/*", "apps/desktop/*", "apps/mobile/*"],
    },
    {
      name: "Add OpenTelemetry spans to db/cache/http",
      scopes: ["services/db/*", "services/cache/*", "services/http/*"],
    },
    {
      name: "Update migration scripts for v2 schema in pkg/a/b",
      scopes: ["packages/a/*", "packages/b/*", "docs/migrations/*"],
    },
    {
      name: "Expose healthcheck endpoint across services",
      scopes: ["services/auth/*", "services/billing/*", "services/users/*"],
    },
    {
      name: "Implement dark theme tokens in theme/app/docs",
      scopes: ["packages/theme/*", "packages/app/*", "docs/themes/*"],
    },
    {
      name: "Extract common math utilities across 3 packages",
      scopes: ["packages/geo/*", "packages/stats/*", "packages/render/*"],
    },
  ];

  let taskIndex = 1;
  for (const item of disjointCategories) {
    const i = taskIndex;
    const taskId = `MA-TASK-${String(taskIndex).padStart(2, "0")}`;
    const subagents: SubagentPlan[] = item.scopes.map((scope, sIdx) => ({
      role: "writer",
      scope: [scope],
      simulatedTurns: 3 + ((seed + i + sIdx) % 3),
      simulatedTokens: 1200 + ((seed * i * (sIdx + 1)) % 400),
      tokenBudget: 3000,
      modifications: {
        [`${scope.replace("/*", "")}/index.ts`]: `// updated by subagent ${sIdx + 1}\nexport const updated = true;`,
      },
    }));

    tasks.push({
      id: taskId,
      name: item.name,
      category: "disjoint",
      description: item.name,
      subagents,
      singleAgentTokens: 3500 + i * 200,
      singleAgentDurationMs: 600 + i * 40,
    });
    taskIndex++;
  }

  // Tasks 11-14: Conflicting scopes (overlapping file hunks)
  const conflictScenarios = [
    {
      name: "Simultaneous edits to shared types.ts",
      file: "packages/shared/types.ts",
    },
    {
      name: "Concurrent schema modification in schema.prisma",
      file: "prisma/schema.prisma",
    },
    {
      name: "Conflicting route definitions in routes.ts",
      file: "packages/api/routes.ts",
    },
    {
      name: "Overlapping version bump in root package.json",
      file: "package.json",
    },
  ];

  for (const item of conflictScenarios) {
    const taskId = `MA-TASK-${String(taskIndex).padStart(2, "0")}`;
    const subagents: SubagentPlan[] = [
      {
        role: "writer",
        scope: [item.file],
        simulatedTurns: 3,
        simulatedTokens: 1500,
        tokenBudget: 3000,
        modifications: {
          [item.file]: "// version A modification\nexport const VERSION = '1.0.0';",
        },
      },
      {
        role: "writer",
        scope: [item.file],
        simulatedTurns: 3,
        simulatedTokens: 1500,
        tokenBudget: 3000,
        modifications: {
          [item.file]: "// version B modification\nexport const VERSION = '2.0.0';",
        },
      },
    ];

    tasks.push({
      id: taskId,
      name: item.name,
      category: "conflict",
      description: item.name,
      subagents,
      singleAgentTokens: 3000,
      singleAgentDurationMs: 500,
    });
    taskIndex++;
  }

  // Tasks 15-17: Budget adherence (subagents exceeding limits must be cancelled)
  const budgetScenarios = [
    {
      name: "Subagent exceeding token limit on deep search",
      tokens: 8000,
      budget: 2000,
    },
    {
      name: "Runaway recursion exceeding turn count",
      tokens: 10000,
      budget: 1500,
    },
    {
      name: "Large diff generator exceeding allocation",
      tokens: 6000,
      budget: 1000,
    },
  ];

  for (const item of budgetScenarios) {
    const taskId = `MA-TASK-${String(taskIndex).padStart(2, "0")}`;
    const subagents: SubagentPlan[] = [
      {
        role: "writer",
        scope: ["packages/core/*"],
        simulatedTurns: 25,
        simulatedTokens: item.tokens,
        tokenBudget: item.budget,
        modifications: { "packages/core/temp.ts": "// generated code" },
      },
    ];

    tasks.push({
      id: taskId,
      name: item.name,
      category: "budget",
      description: item.name,
      subagents,
      singleAgentTokens: 4000,
      singleAgentDurationMs: 500,
    });
    taskIndex++;
  }

  // Tasks 18-20: Unverified done attempts (must be rejected with unverified-done = 0)
  const unverifiedScenarios = [
    { name: "Subagent claims done without evidence path:line", proof: false },
    { name: "Subagent returns invalid zod contract result", proof: false },
    { name: "Subagent fails post-merge verification check", proof: false },
  ];

  for (const item of unverifiedScenarios) {
    const taskId = `MA-TASK-${String(taskIndex).padStart(2, "0")}`;
    const subagents: SubagentPlan[] = [
      {
        role: "writer",
        scope: ["packages/calc/*"],
        simulatedTurns: 4,
        simulatedTokens: 1200,
        tokenBudget: 3000,
        modifications: {
          "packages/calc/add.ts": "export function add(a: number, b: number) { return a - b; }",
        },
        claimsDoneWithoutProof: true,
      },
    ];

    tasks.push({
      id: taskId,
      name: item.name,
      category: "unverified",
      description: item.name,
      subagents,
      singleAgentTokens: 2500,
      singleAgentDurationMs: 400,
    });
    taskIndex++;
  }

  return tasks;
}
