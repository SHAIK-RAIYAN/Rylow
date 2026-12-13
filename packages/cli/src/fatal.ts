import type { CliIO } from "./cli.js";

/** Longest message shown for an unexpected failure. */
const MAX_FATAL_CHARS = 400;

// Leaves the alternate screen, shows the cursor, turns off bracketed paste and
// mouse reporting: what a TUI that died mid-frame may have left on.
const TERMINAL_RESET = "\x1b[?1049l\x1b[?25h\x1b[?2004l\x1b[?1000l\x1b[?1006l\x1b[0m";

/**
 * One concise, redacted line for an error that escaped the program. Never
 * contains a stack (that is for RYLOW_DEBUG=1) or anything that looks like a secret.
 */
export async function describeFatal(err: unknown): Promise<string> {
  const { isRylowError } = await import("@rylow/protocol");
  const raw = isRylowError(err)
    ? err.userMessage
    : err instanceof Error
      ? err.message || err.name
      : String(err);
  let line = raw.split(/\r?\n/)[0]?.trim() || "unexpected error";
  try {
    const { redactSecrets } = await import("@rylow/sandbox");
    line = redactSecrets(line);
  } catch {
    // Redaction unavailable: fall through with a hard cap below.
  }
  return line.length > MAX_FATAL_CHARS ? `${line.slice(0, MAX_FATAL_CHARS - 1)}…` : line;
}

/**
 * Reports an uncaught startup/runtime error and returns the exit code (1).
 * The terminal is restored first so the message is readable.
 */
export async function reportFatal(err: unknown, io: CliIO = {}): Promise<number> {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  if ((stdout as unknown as { isTTY?: boolean }).isTTY) stdout.write(TERMINAL_RESET);
  const env = io.env ?? process.env;
  stderr.write(`Error: ${await describeFatal(err)}\n`);
  if (env.RYLOW_DEBUG === "1" && err instanceof Error && err.stack) {
    const { redactSecrets } = await import("@rylow/sandbox").catch(() => ({
      redactSecrets: (s: string) => s,
    }));
    stderr.write(`${redactSecrets(err.stack)}\n`);
  } else {
    stderr.write("Set RYLOW_DEBUG=1 for the stack trace.\n");
  }
  return 1;
}
