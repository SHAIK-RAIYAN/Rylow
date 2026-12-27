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
      expect(res.message).toBe("No helper agents in this chat.");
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
      expect(res.message).toContain("Helper agents: 1 working, 1 finished");
      expect(res.message).toContain(
        "1. ● explore · working (using read_file) · 3 turns · 3,500 tokens · $0.03",
      );
      expect(res.message).toContain("Map dependencies");
      expect(res.message).toContain("2. ✓ review · done · 4 turns · 5,000 tokens · $0.05");
      expect(res.message).toContain("Stop one with /agents cancel <number>.");
      // Plain words: no internal ids and no model names.
      expect(res.message).not.toContain("agt_");
      expect(res.message).not.toContain("anthropic/");
      expect((res.message ?? "").split("\n").length).toBeLessThanOrEqual(8);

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
      expect(res.message).toContain("test · ");
      expect(res.message).toContain("Run sanity tests");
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
      expect(errRes.message).toContain("Usage: /agents cancel <number>");

      // 2. Cancel non-existent
      const notFoundRes = await executeSlashCommand(
        "/agents cancel agt_nonexistent",
        app.getState(),
      );
      expect(notFoundRes.handled).toBe(true);
      expect(notFoundRes.message).toContain("No running helper matches 'agt_nonexistent'.");

      // 3. Cancel active agent
      const cancelRes = await executeSlashCommand("/agents cancel 1", app.getState());
      expect(cancelRes.handled).toBe(true);
      expect(cancelRes.message).toContain("Stopped explore.");

      // Check monitor now reports cancelled
      const listRes = await executeSlashCommand("/agents", app.getState());
      expect(listRes.message).toContain("explore · stopped");

      // A helper that already stopped cannot be cancelled again, and no event is faked.
      const again = await executeSlashCommand("/agents cancel agt_to_cancel", app.getState());
      expect(again.message).toContain("already finished");
      // Nothing is written to the chat log for a helper that was not running.
      const cancelEvents = app
        .getState()
        .session.getEvents()
        .filter((e) => e.type === "agent.cancelled");
      expect(cancelEvents).toHaveLength(0);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
