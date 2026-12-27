import { readdir } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import process from "node:process";
import {
  computeProjectId,
  isProcessAlive,
  readBackgroundMeta,
  resolveLatestSessionId,
  resumeSession,
  tailSessionEvents,
  writeBackgroundMeta,
} from "@rylow/core";
import type { ParsedArgs } from "../args.js";
import type { CliIO } from "../cli.js";

/** Length of the short id the exit line prints: "ses_" plus 12 characters. */
export const SHORT_SESSION_ID_LENGTH = 16;

export function shortSessionId(id: string): string {
  return id.slice(0, SHORT_SESSION_ID_LENGTH);
}

type PrefixResult =
  | { kind: "exact" | "none" }
  | { kind: "match"; id: string }
  | { kind: "ambiguous"; matches: string[] };

/** Looks `idOrPrefix` up among the session folders; an exact folder name always wins. */
export async function resolveSessionIdPrefix(
  projectSessionsDir: string,
  idOrPrefix: string,
): Promise<PrefixResult> {
  let names: string[];
  try {
    names = await readdir(projectSessionsDir);
  } catch {
    // No sessions folder yet: the normal resume path reports "not found".
    return { kind: "none" };
  }
  if (names.includes(idOrPrefix)) return { kind: "exact" };
  const matches = names.filter((n) => n.startsWith(idOrPrefix));
  if (matches.length === 1) return { kind: "match", id: matches[0] as string };
  if (matches.length > 1) return { kind: "ambiguous", matches };
  return { kind: "none" };
}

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
  // Same folder the session store uses: RYLOW_HOME, else ~/.rylow (os.homedir(), not HOME).
  const rootSessionsDir =
    baseDir ?? path.join(env.RYLOW_HOME || path.join(os.homedir(), ".rylow"), "sessions");
  // A short id (the first characters of a session id, as the exit line prints) resolves
  // to the one session it starts.
  const projectSessionsDir = path.join(rootSessionsDir, projectId);
  const resolved = await resolveSessionIdPrefix(projectSessionsDir, targetSessionId);
  if (resolved.kind === "ambiguous") {
    stderr.write(
      `'${targetSessionId}' matches ${resolved.matches.length} sessions. Use more characters of the id.
`,
    );
    return 1;
  }
  if (resolved.kind === "match") targetSessionId = resolved.id;
  const sessionDir = path.join(projectSessionsDir, targetSessionId);

  // Check if session is an active background process
  const backgroundMeta = await readBackgroundMeta(sessionDir);
  if (backgroundMeta && backgroundMeta.status === "running") {
    const alive = isProcessAlive(backgroundMeta.pid);
    if (alive) {
      // With --json stdout is pure NDJSON: the human lines go to stderr.
      const note = parsed.flags.json ? stderr : stdout;
      note.write(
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
            } else if (event.type === "tool.failed") {
              stdout.write(`[tool] ${event.data.name} failed\n`);
            } else if (event.type === "tool.cancelled") {
              stdout.write(`[tool] ${event.data.name} cancelled\n`);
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
      // The worker is gone but never wrote a result: it crashed or was killed.
      const crashed = !refreshed || refreshed.status === "running";
      const finalStatus = crashed ? "error" : refreshed.status;
      const code = crashed ? 1 : (refreshed.exitCode ?? (finalStatus === "completed" ? 0 : 1));
      if (crashed && refreshed) {
        await writeBackgroundMeta(sessionDir, {
          ...refreshed,
          status: "error",
          exitCode: 1,
          endedAt: new Date().toISOString(),
          error: "The background worker stopped without finishing.",
        });
      }
      note.write(
        `\nBackground session ${crashed ? "stopped unexpectedly" : "finished"} (status: ${finalStatus}, exit code: ${code}).\n`,
      );
      return code;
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
