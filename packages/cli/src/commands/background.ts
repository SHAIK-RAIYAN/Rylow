import { spawn } from "node:child_process";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import process from "node:process";
import { computeProjectId, SessionStore, ToolRegistry, writeBackgroundMeta } from "@rylow/core";
import { type ApprovalMode, isRylowError } from "@rylow/protocol";
import type { ParsedArgs } from "../args.js";
import type { CliIO } from "../cli.js";
import { createRuntime } from "../runtime/bootstrap.js";

export type BackgroundSpawnWorkerFn = (
  args: string[],
  options: {
    detached: boolean;
    cwd: string;
    env: NodeJS.ProcessEnv;
  },
) => { pid: number; unref?: () => void };

/**
 * Detaches a background autonomous agent run and outputs the session ID.
 */
export async function runBackgroundSession(
  parsed: ParsedArgs,
  io: CliIO = {},
  spawnWorker?: BackgroundSpawnWorkerFn,
): Promise<number> {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const env = io.env ?? process.env;

  const prompt =
    typeof parsed.flags.p === "string"
      ? parsed.flags.p
      : [parsed.command === "run" ? "" : parsed.command, ...parsed.positionals]
          .filter(Boolean)
          .join(" ");

  if (!prompt.trim()) {
    stderr.write(
      'Error: missing required prompt for background run.\nUsage: rylow run --background "<prompt>"\n',
    );
    return 2;
  }

  const workspaceRoot = path.resolve(
    typeof parsed.flags.cwd === "string" ? parsed.flags.cwd : io.cwd ? io.cwd() : process.cwd(),
  );

  const baseDir = env.RYLOW_HOME ? path.join(env.RYLOW_HOME, "sessions") : undefined;
  const resumeId = typeof parsed.flags.session === "string" ? parsed.flags.session : undefined;

  // Model, mode and settings come from the same runtime the TUI and `rylow run` use,
  // so a background run never falls back to a hard-coded model. The runtime brings
  // no tools or servers: the detached worker builds its own.
  let runtime: Awaited<ReturnType<typeof createRuntime>>;
  try {
    runtime = await createRuntime({
      cwd: workspaceRoot,
      flags: {
        model: typeof parsed.flags.model === "string" ? parsed.flags.model : undefined,
        mode: typeof parsed.flags.mode === "string" ? parsed.flags.mode : undefined,
      },
      requireModel: true,
      env,
      rylowHome: env.RYLOW_HOME,
      sessionsBaseDir: baseDir,
      resumeSessionId: resumeId,
      toolRegistry: new ToolRegistry(),
    });
  } catch (err) {
    const message = isRylowError(err) ? err.userMessage : (err as Error).message;
    stderr.write(`Error: ${message}
`);
    return 2;
  }
  const { settings } = runtime;
  const session = runtime.session;
  const sessionId = session.getState().meta.id;
  const projectId = computeProjectId(workspaceRoot);
  const allowed = Boolean(settings.agents.background || parsed.flags["allow-background"]);
  await runtime.dispose();
  if (!allowed) {
    // Do not leave behind the empty session the runtime just created.
    if (!resumeId) await fs.rm(session.sessionDir, { recursive: true, force: true });
    stderr.write(
      "Error: Background agent execution requires 'agents.background: true' in settings or passing '--allow-background'.\n",
    );
    return 1;
  }

  const sessionDir = session.sessionDir;
  const logPath = path.join(sessionDir, "background.log");

  await writeBackgroundMeta(sessionDir, {
    pid: 0,
    sessionId,
    projectId,
    prompt,
    startedAt: new Date().toISOString(),
    status: "running",
    logPath,
  });

  let childPid = 0;
  if (spawnWorker) {
    const worker = spawnWorker(
      ["run", "--internal-background-worker", sessionId, `--prompt=${prompt}`],
      {
        detached: true,
        cwd: workspaceRoot,
        env: {
          ...process.env,
          ...env,
          RYLOW_BACKGROUND_WORKER: "1",
        },
      },
    );
    childPid = worker.pid;
    if (typeof worker.unref === "function") {
      worker.unref();
    }
  } else {
    const logFd = fsSync.openSync(logPath, "a");
    const subArgs = [
      "run",
      "--internal-background-worker",
      sessionId,
      "--cwd",
      workspaceRoot,
      `--prompt=${prompt}`,
    ];
    if (parsed.flags.yes) subArgs.push("--yes");
    if (parsed.flags.mode) subArgs.push("--mode", String(parsed.flags.mode));
    if (parsed.flags.model) subArgs.push("--model", String(parsed.flags.model));
    if (baseDir) subArgs.push("--base-dir", baseDir);

    const entry = process.argv[1] || "dist/cli.mjs";
    const spawnArgs = [...process.execArgv, entry, ...subArgs];
    const child = spawn(process.execPath, spawnArgs, {
      detached: true,
      // No console window on Windows.
      windowsHide: true,
      stdio: ["ignore", logFd, logFd],
      cwd: workspaceRoot,
      env: {
        ...process.env,
        ...env,
        RYLOW_BACKGROUND_WORKER: "1",
        ...(baseDir ? { RYLOW_HOME: path.dirname(baseDir) } : {}),
      },
    });
    childPid = child.pid ?? 0;
    child.unref();
    // The child holds its own copy of the log handle.
    fsSync.closeSync(logFd);
    if (childPid === 0) {
      stderr.write("Error: could not start the background worker.\n");
      await writeBackgroundMeta(sessionDir, {
        pid: 0,
        sessionId,
        projectId,
        prompt,
        startedAt: new Date().toISOString(),
        endedAt: new Date().toISOString(),
        status: "error",
        exitCode: 1,
        logPath,
      });
      return 1;
    }
  }

  await writeBackgroundMeta(sessionDir, {
    pid: childPid,
    sessionId,
    projectId,
    prompt,
    startedAt: new Date().toISOString(),
    status: "running",
    logPath,
  });

  if (parsed.flags.json) {
    stdout.write(
      `${JSON.stringify({
        type: "background.started",
        sessionId,
        pid: childPid,
        logPath,
      })}\n`,
    );
  } else {
    stdout.write(
      `Detached background session: ${sessionId} (PID ${childPid})\nLog: ${logPath}\nAttach with: rylow resume ${sessionId}\n`,
    );
  }

  return 0;
}

/**
 * Detached background worker process runner (invoked via `--internal-background-worker <id>`).
 */
export async function runInternalBackgroundWorker(
  sessionId: string,
  parsed: ParsedArgs,
  io: CliIO = {},
): Promise<number> {
  const env = io.env ?? process.env;
  const workspaceRoot = path.resolve(
    typeof parsed.flags.cwd === "string" ? parsed.flags.cwd : process.cwd(),
  );
  const projectId = computeProjectId(workspaceRoot);
  const baseDir =
    typeof parsed.flags["base-dir"] === "string"
      ? parsed.flags["base-dir"]
      : env.RYLOW_HOME
        ? path.join(env.RYLOW_HOME, "sessions")
        : undefined;

  const session = await SessionStore.open({
    projectId,
    sessionId,
    baseDir,
  });

  const prompt =
    typeof parsed.flags.prompt === "string" ? parsed.flags.prompt : parsed.positionals.join(" ");

  const { runHeadless } = await import("../headless/runner.js");
  const res = await runHeadless({
    prompt,
    workspaceRoot,
    sessionStore: session,
    yes: Boolean(parsed.flags.yes),
    mode: typeof parsed.flags.mode === "string" ? (parsed.flags.mode as ApprovalMode) : undefined,
    model: typeof parsed.flags.model === "string" ? parsed.flags.model : undefined,
    isBackground: true,
    handleSignals: true,
    sessionDir: session.sessionDir,
    io,
  });

  return res.exitCode;
}
