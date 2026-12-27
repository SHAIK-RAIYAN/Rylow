import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import process from "node:process";
import { StringDecoder } from "node:string_decoder";
import type { RylowEvent } from "@rylow/protocol";

export interface BackgroundProcessMeta {
  pid: number;
  sessionId: string;
  projectId: string;
  prompt: string;
  startedAt: string;
  endedAt?: string | undefined;
  status: "running" | "waiting_approval" | "completed" | "error" | "cancelled";
  exitCode?: number | undefined;
  error?: string | undefined;
  logPath?: string | undefined;
  pendingApproval?:
    | {
        name: string;
        risk: string;
        args?: Record<string, unknown> | undefined;
        reason?: string | undefined;
      }
    | undefined;
}

/**
 * Reads background session metadata (`background.json`) from the session directory.
 */
export async function readBackgroundMeta(
  sessionDir: string,
): Promise<BackgroundProcessMeta | null> {
  const metaPath = path.join(sessionDir, "background.json");
  if (!existsSync(metaPath)) {
    return null;
  }
  try {
    const raw = await fs.readFile(metaPath, "utf8");
    return JSON.parse(raw) as BackgroundProcessMeta;
  } catch {
    return null;
  }
}

/**
 * Writes background session metadata atomically to `background.json` in the session directory.
 */
export async function writeBackgroundMeta(
  sessionDir: string,
  meta: BackgroundProcessMeta,
): Promise<void> {
  await fs.mkdir(sessionDir, { recursive: true });
  const metaPath = path.join(sessionDir, "background.json");
  const tmpPath = path.join(sessionDir, `background.tmp.${Date.now()}`);
  await fs.writeFile(tmpPath, `${JSON.stringify(meta, null, 2)}\n`, "utf8");
  await fs.rename(tmpPath, metaPath);
}

/**
 * Checks whether an OS process with the given PID is currently running.
 */
export function isProcessAlive(pid: number): boolean {
  if (!pid || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    // EPERM means process exists but we lack permissions to signal it (still alive)
    return code === "EPERM";
  }
}

export interface TailSessionEventsOptions {
  fromOffset?: number | undefined;
  pollIntervalMs?: number | undefined;
  timeoutMs?: number | undefined;
  isAlive?: (() => boolean) | undefined;
  signal?: AbortSignal | undefined;
}

export interface TailSessionEventsResult {
  bytesRead: number;
  eventsCount: number;
  stoppedReason: "completed" | "process_exit" | "timeout" | "aborted";
}

/**
 * Continuously polls and tails events from `events.jsonl`, yielding newly appended events.
 * Finishes when `session.ended` is observed, the process is no longer alive, or timeout/signal fires.
 */
export async function tailSessionEvents(
  eventsPath: string,
  onEvent: (event: RylowEvent) => void,
  options: TailSessionEventsOptions = {},
): Promise<TailSessionEventsResult> {
  const pollIntervalMs = options.pollIntervalMs ?? 50;
  // Follow a live worker for as long as it runs; only a caller without isAlive gets a 30 s cap.
  const timeoutMs = options.timeoutMs ?? (options.isAlive ? Number.POSITIVE_INFINITY : 30000);
  let offset = options.fromOffset ?? 0;
  let eventsCount = 0;
  let stoppedReason: TailSessionEventsResult["stoppedReason"] = "completed";
  const startTime = Date.now();

  let leftover = "";
  let leftoverBytes = 0;
  const decoder = new StringDecoder("utf8");

  while (true) {
    if (options.signal?.aborted) {
      stoppedReason = "aborted";
      break;
    }
    if (Date.now() - startTime > timeoutMs) {
      stoppedReason = "timeout";
      break;
    }

    let fileContent = "";
    try {
      const stat = await fs.stat(eventsPath);
      const statSize = stat.size;
      if (statSize > offset) {
        const handle = await fs.open(eventsPath, "r");
        try {
          const bufferLength = statSize - offset;
          const buffer = Buffer.alloc(bufferLength);
          const { bytesRead } = await handle.read(buffer, 0, bufferLength, offset);
          offset += bytesRead;
          // The decoder keeps a multi-byte character split across reads for the next chunk.
          fileContent = leftover + decoder.write(buffer.subarray(0, bytesRead));
          leftoverBytes = 0;
          leftover = "";
        } finally {
          await handle.close();
        }
      }
    } catch {
      // file might not exist yet if just starting
    }

    if (fileContent) {
      const lines = fileContent.split("\n");
      if (!fileContent.endsWith("\n")) {
        leftover = lines.pop() ?? "";
        leftoverBytes = Buffer.byteLength(leftover, "utf8");
      }
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed) as RylowEvent;
          eventsCount++;
          onEvent(parsed);
          if (parsed.type === "session.ended") {
            stoppedReason = "completed";
            return { bytesRead: offset, eventsCount, stoppedReason };
          }
        } catch {
          // ignore corrupted or partial line
        }
      }
    }

    // Check if worker process is still alive
    if (options.isAlive && !options.isAlive()) {
      // The worker is gone: a torn last line never completes, so stop either way.
      stoppedReason = "process_exit";
      break;
    }

    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }

  // An unparsed partial line is not counted as read, so a caller resuming from here sees it whole.
  return { bytesRead: offset - leftoverBytes, eventsCount, stoppedReason };
}
