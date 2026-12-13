import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Orchestrator } from "@rylow/core";
import type { SubagentResult } from "@rylow/protocol";
import { subagentSpecSchema } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import { InteractiveApp } from "../src/interactive/app.js";
import { executeSlashCommand } from "../src/interactive/commands.js";

const result = (id: string, role: string): SubagentResult => ({
  id,
  role,
  status: "completed",
  summary: "ok",
  findings: [],
  artifacts: [],
  filesChanged: [],
  checks: [],
  assumptions: [],
  risks: [],
  usage: { inputTokens: 1200, outputTokens: 300, costUsd: 0.0123, turns: 4 },
  transcript: "x",
});

describe("/agents shows live state (P11-T05)", () => {
  it("lists id, role, status, truncated task, turns, tokens, cost and elapsed; the status line counts running agents", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-agents-live-"));
    try {
      let release: (() => void) | undefined;
      const gate = new Promise<void>((r) => {
        release = r;
      });
      const orchestrator = new Orchestrator({
        workspaceRoot: tmpDir,
        runnerFn: async (node) => {
          node.turnsUsed = 2;
          node.tokensUsed = 700;
          node.currentTool = "grep";
          await gate;
          return result(node.id, node.spec.role);
        },
      });
      const longTask = `Summarize the package. ${"x".repeat(200)}`;
      await orchestrator.delegate({
        mode: "background",
        agents: [
          subagentSpecSchema.parse({ id: "first", role: "explore", task: longTask }),
          subagentSpecSchema.parse({ id: "second", role: "review", task: "Review the diff now" }),
        ],
      });

      const app = new InteractiveApp({ workspaceRoot: tmpDir, orchestrator, plain: true });
      await app.init();
      // The app asks the orchestrator, so the status line follows without /agents being run.
      expect(orchestrator.getRunningCount()).toBe(2);
      app.render();
      expect(app.getState().status.subagents).toBe(2);

      const running = await executeSlashCommand("/agents", app.getState());
      const text = running.message ?? "";
      expect(text).toContain("2 active");
      expect(text).toContain("[explore]");
      expect(text).toContain("[review]");
      expect(text).toContain("Status:   running (tool: grep)");
      expect(text).toContain("turns: 2");
      expect(text).toContain("tokens: 700");
      expect(text).toContain("elapsed:");
      expect(text).toContain("…"); // the 200-character task is truncated
      expect(text).not.toContain("x".repeat(100));

      release?.();
      await orchestrator.agentWait({});
      const done = await executeSlashCommand("/agents", app.getState());
      expect(done.message).toContain("Status:   completed");
      expect(done.message).toContain("turns: 4");
      expect(done.message).toContain("$0.01");
      expect(orchestrator.getRunningCount()).toBe(0);
      app.render();
      expect(app.getState().status.subagents).toBe(0);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
