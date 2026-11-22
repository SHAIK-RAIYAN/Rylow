import * as path from "node:path";
import process from "node:process";
import {
  computeProjectId,
  isProcessAlive,
  readBackgroundMeta,
  resolveLatestSessionId,
  resumeSession,
  tailSessionEvents,
} from "@rylow/core";
import type { ParsedArgs } from "../args.js";
import type { CliIO } from "../cli.js";

/**
 * Executes the `rylow resume [session-id]` CLI command.
 * Recovers interrupted sessions and launches the interactive TUI, or attaches
 * to a live running background session.
 */
export async function runResumeCommand(parsed: ParsedArgs, io: CliIO = {}): Promise<number> {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const env = io.env ?? process.env;
  const isTTY = Boolean(
    env.RYLOW_TEST_TTY === "1" || (stdout as unknown as { isTTY?: boolean }).isTTY,
  );

  const workspaceRoot = path.resolve(
    typeof parsed.flags.cwd === "string" ? parsed.flags.cwd : process.cwd(),
  );
  const baseDir = env.RYLOW_HOME ? path.join(env.RYLOW_HOME, "sessions") : undefined;

  let targetSessionId = parsed.positionals[0];
  if (!targetSessionId || parsed.flags.last) {
    try {
      targetSessionId = await resolveLatestSessionId(workspaceRoot, baseDir);
    } catch (err) {
      stderr.write(`${(err as Error).message}\n`);
      return 1;
    }
  }

  const projectId = computeProjectId(workspaceRoot);
  const rootSessionsDir =
    baseDir ??
    path.join(
      env.RYLOW_HOME || path.join(env.USERPROFILE || env.HOME || ".", ".rylow"),
      "sessions",
    );
  const sessionDir = path.join(rootSessionsDir, projectId, targetSessionId);

  // Check if session is an active background process
  const backgroundMeta = await readBackgroundMeta(sessionDir);
  if (backgroundMeta && backgroundMeta.status === "running") {
    const alive = isProcessAlive(backgroundMeta.pid);
    if (alive) {
      stdout.write(
        `Attached to active background session: ${targetSessionId} (PID ${backgroundMeta.pid})\nTailing events (Ctrl+C to detach)...\n`,
      );
      const eventsPath = path.join(sessionDir, "events.jsonl");
      await tailSessionEvents(
        eventsPath,
        (event) => {
          if (parsed.flags.json) {
            stdout.write(`${JSON.stringify(event)}\n`);
          } else {
            if (event.type === "turn.started") {
              stdout.write(`\n[turn] Turn started: ${event.data.turnId}\n`);
            } else if (event.type === "assistant.delta") {
              stdout.write(event.data.textDelta);
            } else if (event.type === "tool.started") {
              stdout.write(`\n[tool] ${event.data.name}\n`);
            } else if (event.type === "tool.completed") {
              stdout.write(`[tool] ${event.data.name} completed\n`);
            } else if (event.type === "session.ended") {
              stdout.write(`\n[session] Session ended: ${event.data.reason}\n`);
            }
          }
        },
        {
          isAlive: () => isProcessAlive(backgroundMeta.pid),
        },
      );

      const refreshed = await readBackgroundMeta(sessionDir);
      const finalStatus =
        refreshed?.status === "running" ? "completed" : (refreshed?.status ?? "completed");
      stdout.write(
        `\nBackground session finished (status: ${finalStatus}, exit code: ${refreshed?.exitCode ?? 0}).\n`,
      );
      return refreshed?.exitCode ?? 0;
    }
  }

  if (backgroundMeta && backgroundMeta.status === "waiting_approval") {
    stdout.write(`Session ${targetSessionId} is paused waiting for approval.\n`);
    if (backgroundMeta.pendingApproval) {
      stdout.write(
        `Pending action: Tool '${backgroundMeta.pendingApproval.name}' (${backgroundMeta.pendingApproval.risk})\n`,
      );
      if (backgroundMeta.pendingApproval.reason) {
        stdout.write(`Reason: ${backgroundMeta.pendingApproval.reason}\n`);
      }
    }
  }

  try {
    const result = await resumeSession({
      projectRoot: workspaceRoot,
      sessionId: targetSessionId,
      baseDir,
    });

    const sessionId = result.session.getState().meta.id;
    stdout.write(`Resumed session: ${sessionId}\n`);

    if (result.interruptedToolCalls.length > 0) {
      const names = result.interruptedToolCalls.map((c) => `'${c.name}'`).join(", ");
      stdout.write(
        `Recovered ${result.interruptedToolCalls.length} interrupted tool call(s): ${names} (marked as INTERRUPTED)\n`,
      );
    }

    if (isTTY) {
      const { runInteractiveApp } = await import("../interactive/app.js");
      return runInteractiveApp({
        workspaceRoot,
        session: result.session,
        io,
        plain: parsed.flags.plain,
      });
    }

    return 0;
  } catch (err) {
    stderr.write(`Error resuming session: ${(err as Error).message}\n`);
    return 1;
  }
}
