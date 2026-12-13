import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import type { ModelClient, NormalizedRequest, StreamEvent } from "@rylow/ai";
import { defineToolContract } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { runAgent } from "../src/loop/agent-runner.js";
import { CheckpointManager } from "../src/session/checkpoints.js";
import { SessionStore } from "../src/session/store.js";
import { ToolRegistry } from "../src/tools/registry.js";

const execFileAsync = promisify(execFile);

describe("CheckpointManager (Shadow Git & /undo — M1-T10)", () => {
  let tmpDir: string;
  let shadowGitDir: string;
  let manager: CheckpointManager;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-cp-test-"));
    shadowGitDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-shadow-git-"));

    manager = new CheckpointManager({
      workspaceRoot: tmpDir,
      checkpointsDir: shadowGitDir,
      projectId: "test-proj",
    });
  });

  afterEach(async () => {
    try {
      await fs.rm(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
    try {
      await fs.rm(shadowGitDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  });

  it("initializes a shadow bare repository with core.bare false and default excludes", async () => {
    await manager.init();

    expect(existsSync(path.join(shadowGitDir, "HEAD"))).toBe(true);
    expect(existsSync(path.join(shadowGitDir, "info", "exclude"))).toBe(true);

    const excludeContent = await fs.readFile(path.join(shadowGitDir, "info", "exclude"), "utf8");
    expect(excludeContent).toContain(".git");
    expect(excludeContent).toContain(".rylow");
    expect(excludeContent).toContain("node_modules");
  });

  it("creates snapshot checkpoints and captures changed files", async () => {
    await fs.writeFile(path.join(tmpDir, "file1.txt"), "hello world\n");
    await fs.mkdir(path.join(tmpDir, "src"), { recursive: true });
    await fs.writeFile(path.join(tmpDir, "src", "index.ts"), "export const x = 1;\n");

    const cp1 = await manager.createCheckpoint({
      reason: "session-base",
      description: "Initial session state",
    });

    expect(cp1.id).toMatch(/^cp_[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{26}$/i);
    expect(cp1.gitCommitSha).toHaveLength(40);
    expect(cp1.reason).toBe("session-base");

    // Modify a file and create a new one
    await fs.writeFile(path.join(tmpDir, "file1.txt"), "hello modified world\n");
    await fs.writeFile(path.join(tmpDir, "file2.txt"), "second file\n");

    const cp2 = await manager.createCheckpoint({
      reason: "pre-write",
      description: "Modified file1 and added file2",
    });

    expect(cp2.gitCommitSha).not.toBe(cp1.gitCommitSha);
    expect(cp2.filesChanged).toBeDefined();
    expect(cp2.filesChanged).toContain("file1.txt");
    expect(cp2.filesChanged).toContain("file2.txt");

    const list = await manager.listCheckpoints();
    expect(list.length).toBe(2);
    expect(list[0]?.id).toBe(cp1.id);
    expect(list[1]?.id).toBe(cp2.id);
  });

  it("restores files including deleted and untracked files cleanly (/undo)", async () => {
    // 1. Initial files
    await fs.writeFile(path.join(tmpDir, "a.txt"), "version 1\n");
    await fs.writeFile(path.join(tmpDir, "b.txt"), "to be deleted\n");

    const cp1 = await manager.createCheckpoint({
      reason: "session-base",
      description: "cp1",
    });

    // 2. Introduce mutations: modify a.txt, delete b.txt, add c.txt
    await fs.writeFile(path.join(tmpDir, "a.txt"), "version 2 (corrupted)\n");
    await fs.rm(path.join(tmpDir, "b.txt"));
    await fs.writeFile(path.join(tmpDir, "c.txt"), "new untracked file\n");

    const _cp2 = await manager.createCheckpoint({
      reason: "pre-write",
      description: "cp2",
    });

    expect(await fs.readFile(path.join(tmpDir, "a.txt"), "utf8")).toBe("version 2 (corrupted)\n");
    expect(existsSync(path.join(tmpDir, "b.txt"))).toBe(false);
    expect(existsSync(path.join(tmpDir, "c.txt"))).toBe(true);

    // 3. Restore cp1
    const res = await manager.restoreCheckpoint(cp1.id);

    expect(res.checkpointId).toBe(cp1.id);
    expect(res.gitCommitSha).toBe(cp1.gitCommitSha);
    expect(res.restoredFiles).toContain("a.txt");
    expect(res.restoredFiles).toContain("b.txt");
    expect(res.removedFiles).toContain("c.txt");

    // 4. Verify working tree is exactly as in cp1
    expect(await fs.readFile(path.join(tmpDir, "a.txt"), "utf8")).toBe("version 1\n");
    expect(await fs.readFile(path.join(tmpDir, "b.txt"), "utf8")).toBe("to be deleted\n");
    expect(existsSync(path.join(tmpDir, "c.txt"))).toBe(false);

    // Verify c.txt was moved to .rylow/trash/
    const trashFiles = await fs.readdir(path.join(tmpDir, ".rylow", "trash"));
    expect(trashFiles.some((f) => f.includes("c.txt"))).toBe(true);
  });

  it("leaves the user's real repository and git history untouched", async () => {
    // Initialize a real user repo
    await execFileAsync("git", ["init", tmpDir]);
    await execFileAsync("git", ["-C", tmpDir, "config", "user.name", "User"]);
    await execFileAsync("git", ["-C", tmpDir, "config", "user.email", "user@example.com"]);

    await fs.writeFile(path.join(tmpDir, "user.txt"), "initial user commit\n");
    await execFileAsync("git", ["-C", tmpDir, "add", "-A"]);
    await execFileAsync("git", ["-C", tmpDir, "commit", "-m", "user commit 1"]);

    const userCommitSha = (
      await execFileAsync("git", ["-C", tmpDir, "rev-parse", "HEAD"])
    ).stdout.trim();

    // Now take a Rylow shadow checkpoint
    const cp = await manager.createCheckpoint({
      reason: "pre-write",
      description: "Rylow checkpoint",
    });

    // Rylow checkpoint SHA should NOT match user commit SHA
    expect(cp.gitCommitSha).not.toBe(userCommitSha);

    // Mutate and restore
    await fs.writeFile(path.join(tmpDir, "user.txt"), "tampered by agent\n");
    await manager.restoreCheckpoint(cp.id);

    // File restored
    expect(await fs.readFile(path.join(tmpDir, "user.txt"), "utf8")).toBe("initial user commit\n");

    // User's git log is completely untouched!
    const userLogAfter = (
      await execFileAsync("git", ["-C", tmpDir, "log", "--oneline"])
    ).stdout.trim();
    expect(userLogAfter).toContain("user commit 1");
    expect(userLogAfter).not.toContain("Rylow Checkpoint");

    const finalUserSha = (
      await execFileAsync("git", ["-C", tmpDir, "rev-parse", "HEAD"])
    ).stdout.trim();
    expect(finalUserSha).toBe(userCommitSha);
  });

  it("generates diffs between checkpoints", async () => {
    await fs.writeFile(path.join(tmpDir, "math.ts"), "export const add = 1;\n");
    const cp1 = await manager.createCheckpoint({ reason: "session-base" });

    await fs.writeFile(
      path.join(tmpDir, "math.ts"),
      "export const add = (a: number, b: number) => a + b;\n",
    );
    const cp2 = await manager.createCheckpoint({ reason: "pre-write" });

    const diff = await manager.getDiff(cp1.gitCommitSha, cp2.gitCommitSha);
    expect(diff).toContain("math.ts");
    expect(diff).toContain("-export const add = 1;");
    expect(diff).toContain("+export const add = (a: number, b: number) => a + b;");
  });

  it("adds forced extra paths in one call, skipping only an unaddable one (P07)", async () => {
    // .env is excluded from snapshots by default; extraPaths force it in.
    await fs.writeFile(path.join(tmpDir, ".env"), "A=1\n");
    await fs.writeFile(path.join(tmpDir, "a.txt"), "a\n");
    const cp = await manager.createCheckpoint({
      reason: "user",
      extraPaths: [".env", "does-not-exist.txt"],
    });
    const tree = await execFileAsync("git", [
      "--git-dir",
      shadowGitDir,
      "ls-tree",
      "--name-only",
      cp.gitCommitSha,
    ]);
    expect(tree.stdout.split(/\r?\n/)).toEqual(expect.arrayContaining([".env", "a.txt"]));
    expect(cp.filesChanged).toEqual([]); // root commit
  });

  it("a second manager reuses the shadow repo config and reports changed files (P07)", async () => {
    await fs.writeFile(path.join(tmpDir, "a.txt"), "1\n");
    await manager.createCheckpoint({ reason: "session-base" });
    const again = new CheckpointManager({
      workspaceRoot: tmpDir,
      checkpointsDir: shadowGitDir,
      projectId: "test-proj",
    });
    await fs.writeFile(path.join(tmpDir, "a.txt"), "2\n");
    const cp = await again.createCheckpoint({ reason: "pre-write" });
    expect(cp.filesChanged).toEqual(["a.txt"]);
    const { stdout } = await execFileAsync("git", [
      "--git-dir",
      shadowGitDir,
      "config",
      "--get",
      "core.bare",
    ]);
    expect(stdout.trim()).toBe("false");
  });

  it("agent loop emits checkpoint.created event before executing R1 batch", async () => {
    // Mock client that calls an R1 tool
    const mockClient: ModelClient = {
      async *stream(_req: NormalizedRequest, _signal?: AbortSignal): AsyncIterable<StreamEvent> {
        yield { type: "start", model: "mock" };
        yield {
          type: "tool.call",
          id: "call_write_1",
          name: "write_file_mock",
          args: { path: "out.txt", content: "data" },
        };
        yield {
          type: "end",
          stopReason: "tool_use",
          message: {
            role: "assistant",
            content: [
              {
                type: "tool_call",
                id: "call_write_1",
                name: "write_file_mock",
                args: { path: "out.txt", content: "data" },
              },
            ],
          },
        };
      },
    };

    const toolRegistry = new ToolRegistry();
    const writeToolContract = defineToolContract({
      name: "write_file_mock",
      description: "Mock write tool with R1 risk",
      inputSchema: z.object({ path: z.string(), content: z.string() }),
      outputSchema: z.object({ ok: z.boolean() }),
      risk: "R1",
      concurrencySafe: false,
    });

    toolRegistry.register({
      contract: writeToolContract,
      execute: async () => ({ ok: true, data: { ok: true } }),
    });

    const store = await SessionStore.create({
      baseDir: path.join(tmpDir, ".rylow", "sessions"),
      projectRoot: tmpDir,
    });

    const outcome = await runAgent(
      {
        prompt: "Write a file",
        model: "mock/scripted",
        projectRoot: tmpDir,
        session: store,
        maxTurns: 1,
        // R1 runs without approval in auto-edit. (Before P04-T04 the default
        // "ask" mode executed it anyway because no approval handler was set.)
        mode: "auto-edit",
      },
      {
        modelClient: mockClient,
        toolRegistry,
        checkpointManager: manager,
      },
    );

    // Verify checkpoint.created event was emitted before the tool executed!
    const cpEvent = outcome.events.find((e) => e.type === "checkpoint.created");
    expect(cpEvent).toBeDefined();
    expect(cpEvent?.data).toHaveProperty("checkpointId");
    expect(cpEvent?.data).toHaveProperty("gitCommitSha");

    // Checkpoint event comes before tool.started
    const cpIdx = outcome.events.findIndex((e) => e.type === "checkpoint.created");
    const toolStartIdx = outcome.events.findIndex((e) => e.type === "tool.started");
    expect(cpIdx).toBeLessThan(toolStartIdx);
  });
});
