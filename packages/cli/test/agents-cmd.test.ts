import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Orchestrator, SessionStore } from "@rylow/core";
import { generateEventId } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import { InteractiveApp } from "../src/interactive/app.js";
import { executeSlashCommand } from "../src/interactive/commands.js";

describe("/agents Slash Command & Monitor UI (M4-T03)", () => {
  it("/agents with no subagents returns empty monitor state", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-agents-test-"));
    try {
      const app = new InteractiveApp({ workspaceRoot: tmpDir, plain: true });
      await app.init();

      const res = await executeSlashCommand("/agents", app.getState());
      expect(res.handled).toBe(true);
      expect(res.message).toContain("Subagents Monitor:");
      expect(res.message).toContain("No active or completed subagents in this session.");
      expect(app.getState().status.subagents).toBe(0);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("/agents reconstructs subagent monitor view from session events", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-agents-test-"));
    try {
      const session = await SessionStore.create({
        projectRoot: tmpDir,
        model: "openai/gpt-4o",
      });

      // Append agent lifecycle events
      await session.append({
        v: 1,
        id: generateEventId(),
        ts: new Date().toISOString(),
        session: session.sessionId,
        agent: "agt_explore_1",
        type: "agent.spawned",
        data: {
          agentId: "agt_explore_1",
          role: "explore",
          model: "anthropic/claude-3-7-sonnet",
          task: "Map dependencies",
        },
      });

      await session.append({
        v: 1,
        id: generateEventId(),
        ts: new Date().toISOString(),
        session: session.sessionId,
        agent: "agt_explore_1",
        type: "agent.progress",
        data: {
          agentId: "agt_explore_1",
          tool: "read_file",
          turns: 3,
          tokens: 3500,
          cost: 0.03,
        },
      });

      await session.append({
        v: 1,
        id: generateEventId(),
        ts: new Date().toISOString(),
        session: session.sessionId,
        agent: "agt_review_2",
        type: "agent.spawned",
        data: {
          agentId: "agt_review_2",
          role: "review",
          model: "openai/gpt-4o",
          task: "Review changes",
        },
      });

      await session.append({
        v: 1,
        id: generateEventId(),
        ts: new Date().toISOString(),
        session: session.sessionId,
        agent: "agt_review_2",
        type: "agent.completed",
        data: {
          agentId: "agt_review_2",
          result: {
            id: "agt_review_2",
            role: "review",
            status: "completed",
            summary: "Review clean",
            filesChanged: ["src/auth.ts"],
            usage: {
              turns: 4,
              inputTokens: 4000,
              outputTokens: 1000,
              costUsd: 0.05,
            },
          },
        },
      });

      const app = new InteractiveApp({ workspaceRoot: tmpDir, session, plain: true });
      await app.init();

      const res = await executeSlashCommand("/agents", app.getState());
      expect(res.handled).toBe(true);
      expect(res.message).toContain("Subagents Monitor (1 active, 1 finished):");
      expect(res.message).toContain("agt_explore_1 [explore] anthropic/claude-3-7-sonnet");
      expect(res.message).toContain("Status:   running (tool: read_file)");
      expect(res.message).toContain("turns: 3, tokens: 3.5k ($0.03), elapsed:");
      expect(res.message).toContain("agt_review_2 [review] openai/gpt-4o");
      expect(res.message).toContain("Status:   succeeded (files: 1)");
      expect(res.message).toContain("turns: 4, tokens: 5.0k ($0.05), elapsed:");
      expect(res.message).toContain("Keybindings / Actions:");

      expect(app.getState().status.subagents).toBe(1);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("/agents queries orchestrator directly when present", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-agents-test-"));
    try {
      const orchestrator = new Orchestrator({
        sessionId: "ses_orch_test",
        workspaceRoot: tmpDir,
        runnerFn: async (node) => {
          node.currentTool = "grep";
          return {
            id: node.id,
            role: node.spec.role,
            status: "completed",
            summary: "Orchestrator test finished",
            findings: [],
            artifacts: [],
            filesChanged: [],
            checks: [],
            assumptions: [],
            risks: [],
            usage: { inputTokens: 500, outputTokens: 200, costUsd: 0.005, turns: 2 },
            transcript: "events.jsonl",
          };
        },
      });

      // Delegate one background subagent
      await orchestrator.delegate({
        mode: "background",
        agents: [
          {
            id: "agt_bg_1",
            role: "test",
            task: "Run sanity tests",
            model: "anthropic/claude-3-7-sonnet",
            budget: { maxCostUsd: 0.1 },
          },
        ],
      });

      const app = new InteractiveApp({
        workspaceRoot: tmpDir,
        orchestrator,
        plain: true,
      });
      await app.init();

      const res = await executeSlashCommand("/agents list", app.getState());
      expect(res.handled).toBe(true);
      expect(res.message).toContain("agt_bg_1");
      expect(res.message).toContain("[test]");
      expect(res.message).toContain("anthropic/claude-3-7-sonnet");
      expect(res.message).toContain("Task:     Run sanity tests");
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("/agents cancel terminates targeted subagent", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-agents-test-"));
    try {
      const orchestrator = new Orchestrator({
        sessionId: "ses_cancel_test",
        workspaceRoot: tmpDir,
        runnerFn: async () => {
          // Keep running until aborted
          await new Promise((resolve) => setTimeout(resolve, 5000));
          throw new Error("unreachable");
        },
      });

      await orchestrator.delegate({
        mode: "background",
        agents: [
          {
            id: "agt_to_cancel",
            role: "explore",
            task: "Long running exploration",
          },
        ],
      });

      const app = new InteractiveApp({
        workspaceRoot: tmpDir,
        orchestrator,
        plain: true,
      });
      await app.init();

      // 1. Missing id
      const errRes = await executeSlashCommand("/agents cancel", app.getState());
      expect(errRes.handled).toBe(true);
      expect(errRes.message).toContain("Usage: /agents cancel <agent-id>");

      // 2. Cancel non-existent
      const notFoundRes = await executeSlashCommand(
        "/agents cancel agt_nonexistent",
        app.getState(),
      );
      expect(notFoundRes.handled).toBe(true);
      expect(notFoundRes.message).toContain(
        "No active or recognized subagent found with ID 'agt_nonexistent'.",
      );

      // 3. Cancel active agent
      const cancelRes = await executeSlashCommand("/agents cancel agt_to_cancel", app.getState());
      expect(cancelRes.handled).toBe(true);
      expect(cancelRes.message).toContain("Subagent 'agt_to_cancel' cancelled.");

      // Check monitor now reports cancelled
      const listRes = await executeSlashCommand("/agents", app.getState());
      expect(listRes.message).toContain("agt_to_cancel");
      expect(listRes.message).toContain("Status:   cancelled");
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
