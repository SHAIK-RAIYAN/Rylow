import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAgent } from "../src/loop/agent-runner.js";
import { CheckpointManager } from "../src/session/checkpoints.js";
import { SessionStore } from "../src/session/store.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { registerFakeTool, ScriptedClient } from "./helpers/loop-harness.js";

describe("checkpoint failures are visible (P04-T10)", () => {
  let tempDir: string;
  let shadowDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-cpfail-"));
    shadowDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-cpfail-git-"));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
    await fs.rm(shadowDir, { recursive: true, force: true });
  });

  it("a failed checkpoint raises a warning and the edit still runs", async () => {
    const registry = new ToolRegistry();
    let writes = 0;
    registerFakeTool(registry, "write_file", "R1", { onExecute: () => writes++ });
    const failing = {
      createCheckpoint: async () => {
        throw new Error("disk full");
      },
    } as unknown as CheckpointManager;
    const session = await SessionStore.create({ projectRoot: tempDir, baseDir: tempDir });

    const outcome = await runAgent(
      {
        prompt: "edit",
        projectRoot: tempDir,
        session,
        model: "mock/model",
        mode: "auto-edit",
      },
      {
        modelClient: new ScriptedClient([
          { toolCalls: [{ id: "w1", name: "write_file", args: { path: "a.ts" } }] },
          { text: "done" },
        ]),
        toolRegistry: registry,
        checkpointManager: failing,
      },
    );

    expect(outcome.status).toBe("done");
    expect(writes).toBe(1);
    const warning = outcome.events.find((e) => e.type === "error.raised");
    expect(warning?.type === "error.raised" && warning.data.severity).toBe("warning");
    expect(warning?.type === "error.raised" && warning.data.error.userMessage).toBe(
      "Checkpoint failed — /undo will not cover this change: disk full",
    );
    await session.close();
  });

  it("removes only a stale index.lock (older than 60 s)", async () => {
    await fs.writeFile(path.join(tempDir, "a.txt"), "one", "utf8");
    const manager = new CheckpointManager({
      workspaceRoot: tempDir,
      checkpointsDir: shadowDir,
      projectId: "lock-test",
    });
    await manager.createCheckpoint({ reason: "user" });
    const lock = path.join(shadowDir, "index.lock");

    // A fresh lock may belong to a running git process: it is kept, so git fails.
    await fs.writeFile(lock, "", "utf8");
    await fs.writeFile(path.join(tempDir, "a.txt"), "two", "utf8");
    await expect(manager.createCheckpoint({ reason: "user" })).rejects.toThrow();
    await expect(fs.stat(lock)).resolves.toBeDefined();

    // A lock left behind by a crash long ago is cleared and the checkpoint succeeds.
    const old = new Date(Date.now() - 120_000);
    await fs.utimes(lock, old, old);
    await expect(manager.createCheckpoint({ reason: "user" })).resolves.toBeDefined();
  });
});
