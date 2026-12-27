import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import process from "node:process";

/** Thrown when another live Rylow process already writes to the session. */
export class SessionLockedError extends Error {
  readonly pid: number;
  constructor(sessionDir: string, pid: number) {
    super(
      `This session is open in another Rylow process (pid ${pid}). Close it first, or start a new session. (${sessionDir})`,
    );
    this.name = "SessionLockedError";
    this.pid = pid;
  }
}

interface LockBody {
  pid: number;
  host: string;
  startedAt: string;
}

/** Lock files this process holds, with a count so a double open in one process stays valid. */
const held = new Map<string, number>();

/** True when a process with this pid exists (EPERM means it exists but is not ours). */
export function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function sessionLockPath(sessionDir: string): string {
  return path.join(sessionDir, "session.lock");
}

/** Pid of the live process that holds the session (this one included), or undefined when it is free. */
export async function sessionLockHolder(sessionDir: string): Promise<number | undefined> {
  const lockPath = sessionLockPath(sessionDir);
  if (held.has(lockPath)) return process.pid;
  try {
    const body = JSON.parse(await fs.readFile(lockPath, "utf8")) as Partial<LockBody>;
    if (body.pid && body.host === os.hostname() && pidAlive(body.pid)) return body.pid;
  } catch {
    // no lock file, or an unreadable one: free
  }
  return undefined;
}

/**
 * Takes the single-writer lock of a session directory. A lock left by a dead
 * process (or another host's stale copy) is taken over. Returns a release function.
 */
export async function acquireSessionLock(sessionDir: string): Promise<() => Promise<void>> {
  const lockPath = sessionLockPath(sessionDir);
  const body: LockBody = {
    pid: process.pid,
    host: os.hostname(),
    startedAt: new Date().toISOString(),
  };
  const release = async (): Promise<void> => {
    const n = (held.get(lockPath) ?? 1) - 1;
    if (n > 0) {
      held.set(lockPath, n);
      return;
    }
    held.delete(lockPath);
    await fs.rm(lockPath, { force: true });
  };

  if (held.has(lockPath)) {
    held.set(lockPath, (held.get(lockPath) ?? 0) + 1);
    return release;
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await fs.writeFile(lockPath, JSON.stringify(body), { flag: "wx" });
      held.set(lockPath, 1);
      return release;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
    let existing: Partial<LockBody> = {};
    try {
      existing = JSON.parse(await fs.readFile(lockPath, "utf8")) as Partial<LockBody>;
    } catch {
      // Unreadable or torn lock file: treat as stale.
    }
    const pid = existing.pid ?? 0;
    if (pid === process.pid) {
      held.set(lockPath, 1);
      return release;
    }
    if (pid > 0 && existing.host === body.host && pidAlive(pid)) {
      throw new SessionLockedError(sessionDir, pid);
    }
    await fs.rm(lockPath, { force: true });
  }
  throw new SessionLockedError(sessionDir, 0);
}
