import * as path from "node:path";
import process from "node:process";
import { resumeSession } from "@rylow/core";
import type { ParsedArgs } from "../args.js";
import type { CliIO } from "../cli.js";

/**
 * Executes the `rylow resume [session-id]` CLI command.
 * Recovers interrupted sessions and launches the interactive TUI.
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
  const targetSessionId = parsed.positionals[0];
  const baseDir = env.RYLOW_HOME ? path.join(env.RYLOW_HOME, "sessions") : undefined;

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
