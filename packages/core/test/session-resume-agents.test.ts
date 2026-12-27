import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { generateEventId, type RylowEvent } from "@rylow/protocol";
import { createFixture } from "@rylow/testkit";
import { describe, expect, it } from "vitest";
import { WorktreeManager } from "../src/orchestrator/worktree.js";
import { resumeSession } from "../src/session/resume.js";
import { SessionStore } from "../src/session/store.js";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "ignore"] }).toString();

describe("resume with orphaned subagents", { timeout: 60000 }, () => {
  it("marks running subagents interrupted and removes their worktrees", async () => {
    const fixture = createFixture("b6-orphans", { git: true });
    const root = fixture.root;
    try {
      await fs.writeFile(path.join(root, "a.txt"), "x\n");
      git(root, "add", "-A");
      git(root, "commit", "-m", "init", "--no-gpg-sign");
      const base = path.join(root, ".sessions");
      const store = await SessionStore.create({ projectRoot: root, baseDir: base });
      const sid = store.sessionId;
      const manager = new WorktreeManager(root);
      const wt = await manager.createWorktree({ agentId: "agt_orphan", sessionId: sid });
      const spawned = {
        v: 1,
        id: generateEventId(),
        ts: new Date().toISOString(),
        session: sid,
        agent: "main",
        type: "agent.spawned",
        data: { agentId: "agt_orphan", role: "implement", task: "Do the work.", mode: "write" },
      } as RylowEvent;
      await store.append(spawned);
      await store.close();

      const res = await resumeSession({ projectRoot: root, baseDir: base, sessionId: sid });
      expect(res.interruptedAgents).toEqual(["agt_orphan"]);
      const agent = res.session.getState().agents.agt_orphan;
      expect(agent?.status).toBe("failed");
      const failed = res.session.getEvents().find((e) => e.type === "agent.failed");
      expect(JSON.stringify(failed?.data)).toContain("INTERRUPTED");
      await expect(fs.access(wt.path)).rejects.toThrow();
      expect((await manager.listWorktrees()).filter((w) => w.agentId === "agt_orphan")).toEqual([]);
      await res.session.close();
    } finally {
      fixture.cleanup();
    }
  });

  it("prunes leaked worktrees in a custom worktree folder too", async () => {
    const fixture = createFixture("b6-custom-wt", { git: true });
    const root = fixture.root;
    try {
      await fs.writeFile(path.join(root, "a.txt"), "x\n");
      git(root, "add", "-A");
      git(root, "commit", "-m", "init", "--no-gpg-sign");
      const custom = path.join(root, "..", `${path.basename(root)}-custom-wt`);
      const manager = new WorktreeManager(root, custom);
      const wt = await manager.createWorktree({ agentId: "agt_old" });
      const marker = path.join(wt.path, ".rylow-agent");
      const body = JSON.parse(await fs.readFile(marker, "utf8")) as Record<string, unknown>;
      body.pid = 2 ** 22 + 99;
      await fs.writeFile(marker, JSON.stringify(body));
      expect(await manager.pruneWorktrees()).toBe(1);
      await expect(fs.access(wt.path)).rejects.toThrow();
      await fs.rm(custom, { recursive: true, force: true });
    } finally {
      fixture.cleanup();
    }
  });
});
