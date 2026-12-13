import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import process from "node:process";
import { generateEventId, type RylowEvent } from "@rylow/protocol";
import { computeProjectId, SessionStore } from "./store.js";

export interface ResumeSessionOptions {
  projectRoot: string;
  sessionId?: string | undefined;
  baseDir?: string | undefined;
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
  const rootSessionsDir =
    baseDir ??
    path.join(
      process.env.RYLOW_HOME ||
        path.join(process.env.USERPROFILE || process.env.HOME || ".", ".rylow"),
      "sessions",
    );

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

  // Rank by mtime of events.jsonl
  let latestSessionId = sessionDirs[0] ?? "";
  let latestMtime = 0;

  for (const id of sessionDirs) {
    const eventsPath = path.join(projectSessionsDir, id, "events.jsonl");
    try {
      const stat = await fs.stat(eventsPath);
      if (stat.mtimeMs > latestMtime) {
        latestMtime = stat.mtimeMs;
        latestSessionId = id;
      }
    } catch {
      // ignore empty or unreadable dirs
    }
  }

  return latestSessionId;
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
  const interrupted = findInterruptedToolCalls(events);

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
    resumedEventId: resumeEvent.id,
  };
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
  const rootSessionsDir =
    options.baseDir ??
    path.join(
      process.env.RYLOW_HOME ||
        path.join(process.env.USERPROFILE || process.env.HOME || ".", ".rylow"),
      "sessions",
    );
  const projectDir = path.join(rootSessionsDir, computeProjectId(projectRoot));
  let ids: string[];
  try {
    ids = (await fs.readdir(projectDir, { withFileTypes: true }))
      .filter((e) => e.isDirectory() && e.name !== options.excludeId)
      .map((e) => e.name);
  } catch {
    return [];
  }

  const rows: SessionListing[] = [];
  for (const id of ids) {
    const eventsPath = path.join(projectDir, id, "events.jsonl");
    let stat: Awaited<ReturnType<typeof fs.stat>>;
    let raw: string;
    try {
      stat = await fs.stat(eventsPath);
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
    rows.push({ id, updatedAt: Number(stat.mtimeMs), firstPrompt, turns, model });
  }
  rows.sort((a, b) => b.updatedAt - a.updatedAt);
  return rows.slice(0, options.limit ?? 20);
}
