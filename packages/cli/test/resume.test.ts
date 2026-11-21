import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { SessionStore } from "@rylow/core";
import { generateEventId } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli.js";

function createMockIo(env: NodeJS.ProcessEnv = {}) {
  let stdoutData = "";
  let stderrData = "";

  const io = {
    stdout: {
      write: (data: string) => {
        stdoutData += data;
        return true;
      },
    },
    stderr: {
      write: (data: string) => {
        stderrData += data;
        return true;
      },
    },
    env,
  };

  return {
    io,
    getStdout: () => stdoutData,
    getStderr: () => stderrData,
  };
}

describe("CLI Resume Command (M1-T21)", () => {
  let tmpDir: string;
  let workspaceRoot: string;
  let sessionsDir: string;

  beforeEach(async () => {
    tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "rylow-cli-resume-test-"));
    workspaceRoot = path.join(tmpDir, "workspace");
    sessionsDir = path.join(tmpDir, "sessions");
    await fs.promises.mkdir(workspaceRoot, { recursive: true });
    await fs.promises.mkdir(sessionsDir, { recursive: true });
  });

  afterEach(async () => {
    try {
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it("resumes an existing session in non-TTY mode and reports recovered calls", async () => {
    const session = await SessionStore.create({
      projectRoot: workspaceRoot,
      baseDir: sessionsDir,
      model: "mock/scripted",
    });
    const sessionId = session.getState().meta.id;

    // Simulate crash after tool call started
    await session.append({
      v: 1,
      id: generateEventId(),
      ts: new Date().toISOString(),
      session: sessionId,
      agent: "main",
      type: "assistant.message",
      data: {
        content: [
          {
            type: "tool_call",
            id: "call_test",
            name: "shell",
            args: { command: "ls" },
          },
        ],
      },
    });
    await session.append({
      v: 1,
      id: generateEventId(),
      ts: new Date().toISOString(),
      session: sessionId,
      agent: "main",
      type: "tool.started",
      data: { callId: "call_test", name: "shell", args: {} },
    });
    await session.fsync();

    const { io, getStdout } = createMockIo({
      RYLOW_HOME: tmpDir,
      RYLOW_TEST_TTY: "0",
    });

    const exitCode = await runCli(["resume", sessionId, `--cwd=${workspaceRoot}`], io);

    expect(exitCode).toBe(0);
    const stdout = getStdout();
    expect(stdout).toContain(`Resumed session: ${sessionId}`);
    expect(stdout).toContain("Recovered 1 interrupted tool call(s)");
    expect(stdout).toContain("marked as INTERRUPTED");
  });

  it("returns exit code 1 with error message when session cannot be found", async () => {
    const { io, getStderr } = createMockIo({
      RYLOW_HOME: tmpDir,
      RYLOW_TEST_TTY: "0",
    });

    const exitCode = await runCli(["resume", "nonexistent-session", `--cwd=${workspaceRoot}`], io);

    expect(exitCode).toBe(1);
    expect(getStderr()).toContain("Error resuming session");
  });
});
