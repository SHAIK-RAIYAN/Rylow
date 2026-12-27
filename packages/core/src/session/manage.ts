import * as fs from "node:fs/promises";
import * as path from "node:path";
import { generateEventId, generateSessionId, type RylowEvent } from "@rylow/protocol";
import type { CheckpointManager } from "./checkpoints.js";
import { sessionLockHolder } from "./lock.js";
import { computeProjectId, defaultSessionsDir, SessionStore } from "./store.js";

export interface ForkSessionOptions {
  projectRoot: string;
  sessionId: string;
  /** Copy events up to and including this one (all of them when absent). */
  atEventId?: string | undefined;
  baseDir?: string | undefined;
  onWarning?: ((msg: string) => void) | undefined;
}

async function readEventLines(
  eventsPath: string,
): Promise<Array<{ ev: RylowEvent; line: string }>> {
  const raw = await fs.readFile(eventsPath, "utf8");
  const out: Array<{ ev: RylowEvent; line: string }> = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      out.push({ ev: JSON.parse(line) as RylowEvent, line });
    } catch {
      // torn or corrupt line: not copied
    }
  }
  return out;
}

/**
 * Creates a new session holding a copy of another session's history (up to `atEventId`),
 * with a new id. The source is never changed. The returned store is open and locked.
 */
export async function forkSession(
  options: ForkSessionOptions & { kind?: "fork" | "rewind"; restoredCheckpointId?: string },
): Promise<SessionStore> {
  const baseDir = options.baseDir ?? defaultSessionsDir();
  const projectId = computeProjectId(options.projectRoot);
  const sourceDir = path.join(baseDir, projectId, options.sessionId);
  const all = await readEventLines(path.join(sourceDir, "events.jsonl")).catch(() => {
    throw new Error(`Session ${options.sessionId} was not found for this project.`);
  });
  let kept = all;
  if (options.atEventId) {
    const idx = all.findIndex((e) => e.ev.id === options.atEventId);
    if (idx < 0)
      throw new Error(`Event ${options.atEventId} is not in session ${options.sessionId}.`);
    kept = all.slice(0, idx + 1);
  }
  if (kept.length === 0) throw new Error("There is nothing to copy from that session.");

  const newId = generateSessionId();
  const newDir = path.join(baseDir, projectId, newId);
  await fs.mkdir(path.join(newDir, "artifacts"), { recursive: true });
  const body = kept.map(({ ev }) => `${JSON.stringify({ ...ev, session: newId })}\n`).join("");
  await fs.writeFile(path.join(newDir, "events.jsonl"), body, "utf8");
  await fs
    .cp(path.join(sourceDir, "artifacts"), path.join(newDir, "artifacts"), { recursive: true })
    .catch(() => {});

  const store = await SessionStore.open({
    baseDir,
    projectId,
    sessionId: newId,
    onWarning: options.onWarning,
  });
  const last = kept[kept.length - 1]?.ev;
  await store.append({
    v: 1,
    id: generateEventId(),
    ts: new Date().toISOString(),
    session: newId,
    agent: "main",
    type: "session.forked",
    data: {
      fromSessionId: options.sessionId,
      ...(options.atEventId && last ? { atEventId: last.id } : {}),
      kind: options.kind ?? "fork",
      ...(options.restoredCheckpointId
        ? { restoredCheckpointId: options.restoredCheckpointId }
        : {}),
    },
  } as RylowEvent);
  await store.fsync();
  return store;
}

export interface RewindSessionOptions {
  projectRoot: string;
  sessionId: string;
  /** Which user prompt to go back to: its event id, or its 1-based number among the person's prompts. */
  userTurn: string | number;
  baseDir?: string | undefined;
  /** When given, the files are put back as they were before that prompt. */
  checkpointManager?: Pick<CheckpointManager, "restoreCheckpoint"> | undefined;
  onWarning?: ((msg: string) => void) | undefined;
}

export interface RewindSessionResult {
  session: SessionStore;
  /** The prompt that was rewound to, so the person can edit and send it again. */
  prompt: string;
  restoredCheckpointId?: string | undefined;
  /** One plain line saying what was and was not put back. */
  note: string;
}

/**
 * Goes back to just before one of the person's prompts: a new session with the history
 * before it (the old session stays as it was). When a file checkpoint exists from that
 * point on and a checkpoint manager is given, the files are restored too; otherwise only
 * the conversation is rewound, and the note says so.
 */
export async function rewindSession(options: RewindSessionOptions): Promise<RewindSessionResult> {
  const baseDir = options.baseDir ?? defaultSessionsDir();
  const projectId = computeProjectId(options.projectRoot);
  const all = await readEventLines(
    path.join(baseDir, projectId, options.sessionId, "events.jsonl"),
  ).catch(() => {
    throw new Error(`Session ${options.sessionId} was not found for this project.`);
  });

  const userIdx: number[] = [];
  all.forEach(({ ev }, i) => {
    if (ev.type === "user.message" && (ev.data as { origin?: string }).origin !== "loop") {
      userIdx.push(i);
    }
  });
  const target =
    typeof options.userTurn === "number"
      ? userIdx[options.userTurn - 1]
      : userIdx.find((i) => all[i]?.ev.id === options.userTurn);
  if (target === undefined || target < 1) {
    throw new Error("That prompt is not in this session.");
  }
  const promptEvent = all[target]?.ev;
  const prompt = String((promptEvent?.data as { text?: string } | undefined)?.text ?? "");
  const before = all[target - 1]?.ev;

  // The first file checkpoint taken from that prompt on holds the files as they were before it.
  let checkpoint: { id: string; sha: string } | undefined;
  for (const { ev } of all.slice(target)) {
    if (ev.type === "checkpoint.created") {
      checkpoint = { id: ev.data.checkpointId, sha: ev.data.gitCommitSha };
      break;
    }
  }

  let restoredCheckpointId: string | undefined;
  let note = "Went back in the conversation. No files had changed since then.";
  if (checkpoint) {
    if (options.checkpointManager) {
      try {
        await options.checkpointManager.restoreCheckpoint(checkpoint.sha);
        restoredCheckpointId = checkpoint.id;
        note = "Went back in the conversation and put the files back.";
      } catch (err) {
        note = `Went back in the conversation only. The files could not be restored (${
          err instanceof Error ? err.message : String(err)
        }).`;
      }
    } else {
      note = "Went back in the conversation only. Files were not restored (no checkpoints here).";
    }
  }

  const session = await forkSession({
    projectRoot: options.projectRoot,
    sessionId: options.sessionId,
    atEventId: before?.id,
    baseDir,
    onWarning: options.onWarning,
    kind: "rewind",
    ...(restoredCheckpointId ? { restoredCheckpointId } : {}),
  });
  return { session, prompt, restoredCheckpointId, note };
}

export interface PruneSessionsOptions {
  baseDir?: string | undefined;
  retentionDays?: number | undefined;
  maxTotalMb?: number | undefined;
  /** Sessions never removed (the current one). */
  keepSessionIds?: readonly string[] | undefined;
  now?: number | undefined;
  /** Also applies the checkpoint retention (checkpointManager.retentionDays). */
  checkpointManager?: Pick<CheckpointManager, "prune"> | undefined;
}

export interface PruneSessionsResult {
  removed: string[];
  freedBytes: number;
  /** Old sessions skipped because another live Rylow process holds them. */
  skippedLocked: number;
}

async function dirSize(dir: string): Promise<number> {
  let total = 0;
  let entries: import("node:fs").Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += await dirSize(p);
    else total += (await fs.stat(p).catch(() => null))?.size ?? 0;
  }
  return total;
}

/**
 * Removes sessions older than `retentionDays` (default 30), then the oldest ones while the
 * total is over `maxTotalMb` (default 2048). The current session and any session another live
 * process holds are never removed. Meant to run once at startup.
 */
export async function pruneSessions(
  options: PruneSessionsOptions = {},
): Promise<PruneSessionsResult> {
  const baseDir = options.baseDir ?? defaultSessionsDir();
  const now = options.now ?? Date.now();
  const cutoff = now - (options.retentionDays ?? 30) * 86_400_000;
  const maxBytes = (options.maxTotalMb ?? 2048) * 1024 * 1024;
  const keep = new Set(options.keepSessionIds ?? []);

  const sessions: Array<{ dir: string; id: string; mtime: number; size: number }> = [];
  const projects = await fs.readdir(baseDir, { withFileTypes: true }).catch(() => []);
  for (const proj of projects) {
    if (!proj.isDirectory()) continue;
    const projDir = path.join(baseDir, proj.name);
    for (const s of await fs.readdir(projDir, { withFileTypes: true }).catch(() => [])) {
      if (!s.isDirectory()) continue;
      const dir = path.join(projDir, s.name);
      const st =
        (await fs.stat(path.join(dir, "events.jsonl")).catch(() => null)) ??
        (await fs.stat(dir).catch(() => null));
      if (!st) continue;
      sessions.push({ dir, id: s.name, mtime: st.mtimeMs, size: await dirSize(dir) });
    }
  }

  const result: PruneSessionsResult = { removed: [], freedBytes: 0, skippedLocked: 0 };
  const remove = async (s: (typeof sessions)[number]): Promise<boolean> => {
    if (keep.has(s.id)) return false;
    if ((await sessionLockHolder(s.dir)) !== undefined) {
      result.skippedLocked++;
      return false;
    }
    await fs.rm(s.dir, { recursive: true, force: true });
    result.removed.push(s.id);
    result.freedBytes += s.size;
    return true;
  };

  sessions.sort((a, b) => a.mtime - b.mtime); // oldest first
  let total = sessions.reduce((n, s) => n + s.size, 0);
  const left: typeof sessions = [];
  for (const s of sessions) {
    if (s.mtime < cutoff && (await remove(s))) total -= s.size;
    else left.push(s);
  }
  for (const s of left) {
    if (total <= maxBytes) break;
    if (await remove(s)) total -= s.size;
  }

  for (const proj of projects) {
    if (proj.isDirectory()) await fs.rmdir(path.join(baseDir, proj.name)).catch(() => {});
  }
  await options.checkpointManager?.prune().catch(() => {});
  return result;
}
