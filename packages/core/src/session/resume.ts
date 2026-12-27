import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { generateEventId, type RylowEvent } from "@rylow/protocol";
import { WorktreeManager } from "../orchestrator/worktree.js";
import { computeProjectId, defaultSessionsDir, SessionStore } from "./store.js";

export interface ResumeSessionOptions {
  projectRoot: string;
  sessionId?: string | undefined;
  baseDir?: string | undefined;
  /** settings.agents.worktreeDir, when the subagent worktrees live somewhere else. */
  worktreeDir?: string | undefined;
  onWarning?: ((msg: string) => void) | undefined;
}

export interface InterruptedToolCall {
  callId: string;
  name: string;
}

export interface ResumeSessionResult {
  session: SessionStore;
  interruptedToolCalls: InterruptedToolCall[];
  resumedEventId: string;
  /** Subagents that were still running when the session died; now recorded as interrupted. */
  interruptedAgents: string[];
}

/**
 * Finds dangling tool calls that were started or called by an assistant message
 * but never received a tool.completed, tool.failed, or tool.cancelled event before a crash.
 */
export function findInterruptedToolCalls(events: readonly RylowEvent[]): InterruptedToolCall[] {
  const pendingCalls = new Map<string, string>(); // callId -> toolName

  for (const event of events) {
    if (event.type === "assistant.message") {
      const content = event.data.content;
      for (const block of content) {
        if (block.type === "tool_call") {
          pendingCalls.set(block.id, block.name);
        }
      }
    } else if (
      event.type === "tool.completed" ||
      event.type === "tool.failed" ||
      event.type === "tool.cancelled"
    ) {
      pendingCalls.delete(event.data.callId);
    }
  }

  const result: InterruptedToolCall[] = [];
  for (const [callId, name] of pendingCalls.entries()) {
    result.push({ callId, name });
  }
  return result;
}

/**
 * Resolves the most recent session for a project if no session ID is explicitly provided.
 */
export async function resolveLatestSessionId(
  projectRoot: string,
  baseDir?: string | undefined,
): Promise<string> {
  const rootSessionsDir = baseDir ?? defaultSessionsDir();

  const projectId = computeProjectId(projectRoot);
  const projectSessionsDir = path.join(rootSessionsDir, projectId);

  if (!existsSync(projectSessionsDir)) {
    throw new Error(`No previous sessions found for workspace '${projectRoot}'.`);
  }

  const entries = await fs.readdir(projectSessionsDir, { withFileTypes: true });
  const sessionDirs = entries.filter((e) => e.isDirectory()).map((e) => e.name);

  if (sessionDirs.length === 0) {
    throw new Error(`No previous sessions found for workspace '${projectRoot}'.`);
  }

  // Rank by mtime of events.jsonl. A session that holds only session.started
  // (opened and quit) is skipped, like the picker does.
  let latestSessionId = "";
  let latestMtime = 0;

  for (const id of sessionDirs) {
    const eventsPath = path.join(projectSessionsDir, id, "events.jsonl");
    try {
      const stat = await fs.stat(eventsPath);
      if (stat.mtimeMs > latestMtime && (await hasConversation(eventsPath))) {
        latestMtime = stat.mtimeMs;
        latestSessionId = id;
      }
    } catch {
      // ignore empty or unreadable dirs
    }
  }

  if (!latestSessionId) {
    throw new Error(`No previous sessions found for workspace '${projectRoot}'.`);
  }
  return latestSessionId;
}

/** True when the log holds a user prompt or a turn (reads only the first 64 KB). */
async function hasConversation(eventsPath: string): Promise<boolean> {
  const handle = await fs.open(eventsPath, "r");
  try {
    const buf = Buffer.alloc(65536);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    const head = buf.toString("utf8", 0, bytesRead);
    return (
      head.includes('"type":"user.message"') ||
      head.includes('"type":"turn.started"') ||
      bytesRead === buf.length
    );
  } finally {
    await handle.close();
  }
}

/**
 * Recovers and resumes a session, marking dangling tool calls with INTERRUPTED status
 * and appending a session.resumed event.
 */
export async function resumeSession(options: ResumeSessionOptions): Promise<ResumeSessionResult> {
  const projectId = computeProjectId(options.projectRoot);
  const sessionId =
    options.sessionId ?? (await resolveLatestSessionId(options.projectRoot, options.baseDir));

  // Open session store with crash resilience (handles truncated last lines automatically)
  const session = await SessionStore.open({
    projectId,
    sessionId,
    baseDir: options.baseDir,
    onWarning: options.onWarning,
  });

  const events = session.getEvents();
  const lastEvent = events[events.length - 1];
  const lastEventId = lastEvent?.id ?? generateEventId();

  // Find any dangling tool calls from a previous crash (e.g. kill -9 during tool.started)
  const interrupted = findInterruptedToolCalls(events).filter(
    (c) => !session.skippedSettledCallIds.has(c.callId),
  );

  for (const call of interrupted) {
    const failEvent: RylowEvent = {
      v: 1,
      id: generateEventId(),
      ts: new Date().toISOString(),
      session: sessionId,
      agent: "main",
      type: "tool.failed",
      data: {
        callId: call.callId,
        name: call.name,
        error: "INTERRUPTED: process crashed or terminated before tool completion",
        code: "TOOL_INTERRUPTED",
      },
    };
    await session.append(failEvent);
  }

  // Subagents that never reported back: the process that ran them is gone.
  const orphans = Object.values(session.getState().agents)
    .filter((a) => a.status === "running")
    .map((a) => a.id);
  for (const agentId of orphans) {
    await session.append({
      v: 1,
      id: generateEventId(),
      ts: new Date().toISOString(),
      session: sessionId,
      agent: "main",
      type: "agent.failed",
      data: {
        agentId,
        error:
          "INTERRUPTED: the session ended while this subagent was running. Its unmerged changes were not kept.",
      },
    } as RylowEvent);
  }
  if (orphans.length > 0) await cleanOrphanWorktrees(options, sessionId, new Set(orphans));

  // Append session.resumed event
  const resumeEvent: RylowEvent = {
    v: 1,
    id: generateEventId(),
    ts: new Date().toISOString(),
    session: sessionId,
    agent: "main",
    type: "session.resumed",
    data: {
      projectId,
      resumedFromEventId: lastEventId,
    },
  };
  await session.append(resumeEvent);
  await session.fsync();

  return {
    session,
    interruptedToolCalls: interrupted,
    interruptedAgents: orphans,
    resumedEventId: resumeEvent.id,
  };
}

/** Removes the worktrees of interrupted subagents, and any other worktree leaked by a dead process. */
async function cleanOrphanWorktrees(
  options: ResumeSessionOptions,
  sessionId: string,
  orphanIds: ReadonlySet<string>,
): Promise<void> {
  try {
    const manager = new WorktreeManager(options.projectRoot, options.worktreeDir);
    for (const wt of await manager.listWorktrees()) {
      if (wt.agentId && orphanIds.has(wt.agentId) && wt.sessionId === sessionId) {
        await manager.removeWorktree(wt.path, wt.agentId);
      }
    }
    await manager.pruneWorktrees();
  } catch (err) {
    options.onWarning?.(
      `Could not clean up subagent worktrees: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/** One row of the session picker: what the person needs to recognise a session. */
export interface SessionListing {
  id: string;
  /** mtime of events.jsonl, ms since the epoch. */
  updatedAt: number;
  /** First thing the person typed (empty when the session has no prompt yet). */
  firstPrompt: string;
  turns: number;
  /** Model at the end of the session. */
  model: string;
}

/**
 * Lists a project's sessions, newest first, read from their event logs.
 * Sessions without any turn are skipped (nothing to resume). A malformed line
 * is skipped, never fatal.
 */
export async function listProjectSessions(
  projectRoot: string,
  options: { baseDir?: string | undefined; limit?: number | undefined; excludeId?: string } = {},
): Promise<SessionListing[]> {
  const rootSessionsDir = options.baseDir ?? defaultSessionsDir();
  const projectDir = path.join(rootSessionsDir, computeProjectId(projectRoot));
  let ids: string[];
  try {
    ids = (await fs.readdir(projectDir, { withFileTypes: true }))
      .filter((e) => e.isDirectory() && e.name !== options.excludeId)
      .map((e) => e.name);
  } catch {
    return [];
  }

  // Newest first by file time, then read only as many logs as it takes to fill the list.
  const limit = options.limit ?? 20;
  const stats: Array<{ id: string; mtimeMs: number }> = [];
  for (const id of ids) {
    try {
      const st = await fs.stat(path.join(projectDir, id, "events.jsonl"));
      stats.push({ id, mtimeMs: Number(st.mtimeMs) });
    } catch {
      // no log: nothing to resume
    }
  }
  stats.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const rows: SessionListing[] = [];
  for (const { id, mtimeMs } of stats) {
    if (rows.length >= limit) break;
    const eventsPath = path.join(projectDir, id, "events.jsonl");
    let raw: string;
    try {
      raw = await fs.readFile(eventsPath, "utf8");
    } catch {
      continue;
    }
    let firstPrompt = "";
    let turns = 0;
    let model = "";
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      let ev: { type?: string; data?: Record<string, unknown> };
      try {
        ev = JSON.parse(line);
      } catch {
        continue;
      }
      const d = ev.data ?? {};
      if (ev.type === "session.started" && typeof d.model === "string") model = d.model;
      else if (ev.type === "model.switched" && typeof d.newModel === "string") model = d.newModel;
      else if (ev.type === "turn.started") turns++;
      else if (ev.type === "user.message" && !firstPrompt && d.origin !== "loop") {
        firstPrompt = typeof d.text === "string" ? d.text : "";
      }
    }
    if (turns === 0 && !firstPrompt) continue;
    rows.push({ id, updatedAt: mtimeMs, firstPrompt, turns, model });
  }
  return rows;
}
