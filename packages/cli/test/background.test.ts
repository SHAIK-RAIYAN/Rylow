import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import process from "node:process";
import {
  computeProjectId,
  readBackgroundMeta,
  SessionStore,
  writeBackgroundMeta,
} from "@rylow/core";
import { generateEventId, type RylowEvent } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseArgs } from "../src/args.js";
import { runBackgroundSession } from "../src/commands/background.js";
import { runResumeCommand } from "../src/commands/resume.js";

function createStringWriter(): {
  writer: NodeJS.WritableStream;
  getOutput: () => string;
} {
  let output = "";
  return {
    writer: {
      write: (str: string) => {
        output += str;
        return true;
      },
    } as unknown as NodeJS.WritableStream,
    getOutput: () => output,
  };
}

describe("Background Session & Attach CLI (M4-T13)", () => {
  let tmpHome: string;
  let tmpWorkspace: string;

  beforeEach(async () => {
    tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-bg-home-"));
    tmpWorkspace = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-bg-ws-"));
  });

  afterEach(async () => {
    await fs.rm(tmpHome, { recursive: true, force: true });
    await fs.rm(tmpWorkspace, { recursive: true, force: true });
  });

  it("refuses background execution if agents.background is false and --allow-background is not supplied", async () => {
    const errWriter = createStringWriter();
    const parsed = parseArgs(["run", "--background", "--model", "mock/echo", "analyze codebase"]);

    const exitCode = await runBackgroundSession(
      parsed,
      {
        cwd: () => tmpWorkspace,
        stderr: errWriter.writer,
        env: { RYLOW_HOME: tmpHome },
      },
      () => ({ pid: 1234 }),
    );

    expect(exitCode).toBe(1);
    expect(errWriter.getOutput()).toContain(
      "Error: Background agent execution requires 'agents.background: true'",
    );
  });

  it("spawns background worker and writes background.json when allowed", async () => {
    const outWriter = createStringWriter();
    const parsed = parseArgs([
      "run",
      "--background",
      "--model",
      "mock/echo",
      "--allow-background",
      "run automated tests",
    ]);

    let spawnedArgs: string[] = [];
    const exitCode = await runBackgroundSession(
      parsed,
      {
        cwd: () => tmpWorkspace,
        stdout: outWriter.writer,
        env: { RYLOW_HOME: tmpHome },
      },
      (args) => {
        spawnedArgs = args;
        return { pid: 9876, unref: () => {} };
      },
    );

    expect(exitCode).toBe(0);
    const stdout = outWriter.getOutput();
    expect(stdout).toContain("Detached background session:");
    expect(stdout).toContain("PID 9876");
    expect(spawnedArgs).toContain("--internal-background-worker");

    // Verify background.json exists in session directory
    const projectId = computeProjectId(tmpWorkspace);
    const sessionsDir = path.join(tmpHome, "sessions", projectId);
    const entries = await fs.readdir(sessionsDir);
    expect(entries.length).toBe(1);

    const sessionId = entries[0] ?? "";
    const meta = await readBackgroundMeta(path.join(sessionsDir, sessionId));
    expect(meta).not.toBeNull();
    expect(meta?.pid).toBe(9876);
    expect(meta?.status).toBe("running");
    expect(meta?.prompt).toBe("run automated tests");
  });

  it("emits json metadata on background launch when --json flag is passed", async () => {
    const outWriter = createStringWriter();
    const parsed = parseArgs([
      "run",
      "--background",
      "--model",
      "mock/echo",
      "--allow-background",
      "--json",
      "check dependencies",
    ]);

    const exitCode = await runBackgroundSession(
      parsed,
      {
        cwd: () => tmpWorkspace,
        stdout: outWriter.writer,
        env: { RYLOW_HOME: tmpHome },
      },
      () => ({ pid: 5432, unref: () => {} }),
    );

    expect(exitCode).toBe(0);
    const line = JSON.parse(outWriter.getOutput().trim());
    expect(line.type).toBe("background.started");
    expect(line.pid).toBe(5432);
    expect(typeof line.sessionId).toBe("string");
  });

  it("attaches to live background session, tails events, and reports completion", async () => {
    const session = await SessionStore.create({
      projectRoot: tmpWorkspace,
      baseDir: path.join(tmpHome, "sessions"),
    });
    const sessionId = session.getState().meta.id;
    const sessionDir = session.sessionDir;

    // Mark as running with current process PID so isProcessAlive returns true
    await writeBackgroundMeta(sessionDir, {
      pid: process.pid,
      sessionId,
      projectId: computeProjectId(tmpWorkspace),
      prompt: "background indexing",
      startedAt: new Date().toISOString(),
      status: "running",
    });

    // Simulate events written to events.jsonl
    setTimeout(async () => {
      const ev1: RylowEvent = {
        v: 1,
        id: generateEventId(),
        ts: new Date().toISOString(),
        session: sessionId,
        agent: "main",
        type: "turn.started",
        data: { turnId: "turn_bg_1" },
      };
      const ev2: RylowEvent = {
        v: 1,
        id: generateEventId(),
        ts: new Date().toISOString(),
        session: sessionId,
        agent: "main",
        type: "session.ended",
        data: { reason: "done" },
      };
      await writeBackgroundMeta(sessionDir, {
        pid: process.pid,
        sessionId,
        projectId: computeProjectId(tmpWorkspace),
        prompt: "background indexing",
        startedAt: new Date().toISOString(),
        endedAt: new Date().toISOString(),
        status: "completed",
        exitCode: 0,
      });

      await session.append(ev1);
      await session.append(ev2);
      await session.fsync();
    }, 50);

    const outWriter = createStringWriter();
    const parsed = parseArgs(["resume", sessionId, "--cwd", tmpWorkspace]);
    const exitCode = await runResumeCommand(parsed, {
      cwd: () => tmpWorkspace,
      stdout: outWriter.writer,
      env: { RYLOW_HOME: tmpHome, RYLOW_TEST_TTY: "0" },
    });

    expect(exitCode).toBe(0);
    const stdout = outWriter.getOutput();
    expect(stdout).toContain(`Attached to active background session: ${sessionId}`);
    expect(stdout).toContain("Turn started: turn_bg_1");
    expect(stdout).toContain("Session ended: done");
    expect(stdout).toContain("Background session finished (status: completed, exit code: 0)");
  });

  it("reports pending approval when resuming a paused background session", async () => {
    const session = await SessionStore.create({
      projectRoot: tmpWorkspace,
      baseDir: path.join(tmpHome, "sessions"),
    });
    const sessionId = session.getState().meta.id;
    const sessionDir = session.sessionDir;

    await writeBackgroundMeta(sessionDir, {
      pid: 11111,
      sessionId,
      projectId: computeProjectId(tmpWorkspace),
      prompt: "deploy project",
      startedAt: new Date().toISOString(),
      status: "waiting_approval",
      pendingApproval: {
        name: "shell",
        risk: "R2",
        reason: "Mutating shell command requires approval",
      },
    });

    const outWriter = createStringWriter();
    const parsed = parseArgs(["resume", sessionId, "--cwd", tmpWorkspace]);
    await runResumeCommand(parsed, {
      cwd: () => tmpWorkspace,
      stdout: outWriter.writer,
      env: { RYLOW_HOME: tmpHome, RYLOW_TEST_TTY: "0" },
    });

    const stdout = outWriter.getOutput();
    expect(stdout).toContain(`Session ${sessionId} is paused waiting for approval.`);
    expect(stdout).toContain("Pending action: Tool 'shell' (R2)");
    expect(stdout).toContain("Reason: Mutating shell command requires approval");
  });
});

describe("headless background run that fails on configuration", () => {
  it("records the run as error instead of leaving it running", async () => {
    const { runHeadless } = await import("../src/headless/runner.js");
    const { ToolRegistry } = await import("@rylow/core");
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-bgcfg-home-"));
    const ws = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-bgcfg-ws-"));
    const sessionDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-bgcfg-sess-"));
    try {
      await writeBackgroundMeta(sessionDir, {
        pid: process.pid,
        sessionId: "ses_cfg",
        projectId: computeProjectId(ws),
        prompt: "hello there",
        startedAt: new Date().toISOString(),
        status: "running",
      });
      const err = createStringWriter();
      const res = await runHeadless({
        prompt: "do the thing",
        // A bare model id names no provider: the loop rejects it as a config error.
        model: "bare-model-id",
        workspaceRoot: ws,
        isBackground: true,
        sessionDir,
        toolRegistry: new ToolRegistry(),
        modelClient: { stream: async function* () {} } as never,
        io: {
          stdout: createStringWriter().writer,
          stderr: err.writer,
          env: { RYLOW_HOME: home },
        },
      });
      expect(res.exitCode).toBe(2);
      const meta = await readBackgroundMeta(sessionDir);
      expect(meta?.status).toBe("error");
      expect(meta?.exitCode).toBe(2);
    } finally {
      await fs.rm(home, { recursive: true, force: true });
      await fs.rm(ws, { recursive: true, force: true });
      await fs.rm(sessionDir, { recursive: true, force: true });
    }
  });
});
