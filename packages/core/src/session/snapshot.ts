import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { SessionState } from "./fold.js";

export interface SessionSnapshot {
  version: 1;
  sessionId: string;
  projectId: string;
  lastEventId: string;
  eventCount: number;
  checksum: string;
  state: SessionState;
  createdAt: string;
}

/**
 * Computes a deterministic SHA-256 checksum for a snapshot state.
 */
export function computeSnapshotChecksum(
  state: SessionState,
  lastEventId: string,
  eventCount: number,
): string {
  const content = `${lastEventId}:${eventCount}:${JSON.stringify(state)}`;
  return createHash("sha256").update(content).digest("hex");
}

/**
 * Atomically writes a snapshot file to the session directory.
 * Writes to a temporary file first, then atomically renames it.
 */
export async function writeSnapshot(
  sessionDir: string,
  state: SessionState,
  lastEventId: string,
  eventCount: number,
): Promise<SessionSnapshot> {
  // 1. Freeze state, lastEventId, and serialize snapshot synchronously before any await
  const clonedState: SessionState = structuredClone(state);
  const frozenLastEventId = lastEventId;
  const frozenEventCount = eventCount;
  const checksum = computeSnapshotChecksum(clonedState, frozenLastEventId, frozenEventCount);
  const snapshot: SessionSnapshot = {
    version: 1,
    sessionId: clonedState.meta.id,
    projectId: clonedState.meta.projectId,
    lastEventId: frozenLastEventId,
    eventCount: frozenEventCount,
    checksum,
    state: clonedState,
    createdAt: new Date().toISOString(),
  };

  // Write compact JSON (no pretty-printing per P04-T11)
  const payload = JSON.stringify(snapshot);

  const snapshotsDir = path.join(sessionDir, "snapshots");
  await fs.mkdir(snapshotsDir, { recursive: true });

  // 2. Write point-in-time snapshot file
  const historyPath = path.join(snapshotsDir, `snapshot-${frozenEventCount}.json`);
  await fs.writeFile(historyPath, payload, "utf8");

  // 3. Keep only the latest 2 snapshot files in history
  try {
    const entries = await fs.readdir(snapshotsDir);
    const snapshotFiles = entries
      .filter((name) => name.startsWith("snapshot-") && name.endsWith(".json"))
      .map((name) => {
        const match = name.match(/^snapshot-(\d+)\.json$/);
        const count = match?.[1] ? parseInt(match[1], 10) : 0;
        return { name, count };
      })
      .sort((a, b) => a.count - b.count);

    if (snapshotFiles.length > 2) {
      const toDelete = snapshotFiles.slice(0, snapshotFiles.length - 2);
      for (const file of toDelete) {
        try {
          await fs.unlink(path.join(snapshotsDir, file.name));
        } catch {
          // ignore unlink error
        }
      }
    }
  } catch {
    // ignore readdir error
  }

  // 4. Write latest snapshot.json atomically via .tmp file
  const latestPath = path.join(sessionDir, "snapshot.json");
  const tmpPath = path.join(sessionDir, `snapshot.json.tmp.${Date.now()}`);

  await fs.writeFile(tmpPath, payload, "utf8");
  await fs.rename(tmpPath, latestPath);

  return snapshot;
}

/**
 * Reads and validates the latest snapshot file from the session directory.
 * Returns null if snapshot is missing or corrupt.
 */
export async function readLatestSnapshot(
  sessionDir: string,
  onWarning?: (msg: string) => void,
): Promise<SessionSnapshot | null> {
  const latestPath = path.join(sessionDir, "snapshot.json");
  if (!existsSync(latestPath)) {
    return null;
  }

  let raw: string;
  try {
    raw = await fs.readFile(latestPath, "utf8");
  } catch (err: unknown) {
    onWarning?.(`Failed to read snapshot file: ${(err as Error).message}`);
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err: unknown) {
    onWarning?.(`Corrupt JSON in snapshot file: ${(err as Error).message}`);
    return null;
  }

  if (
    !parsed ||
    typeof parsed !== "object" ||
    (parsed as Record<string, unknown>).version !== 1 ||
    typeof (parsed as Record<string, unknown>).lastEventId !== "string" ||
    typeof (parsed as Record<string, unknown>).checksum !== "string" ||
    typeof (parsed as Record<string, unknown>).state !== "object"
  ) {
    onWarning?.("Snapshot file has invalid schema; ignoring snapshot");
    return null;
  }

  const snapshot = parsed as SessionSnapshot;
  const expectedChecksum = computeSnapshotChecksum(
    snapshot.state,
    snapshot.lastEventId,
    snapshot.eventCount,
  );

  if (snapshot.checksum !== expectedChecksum) {
    onWarning?.("Snapshot checksum mismatch; snapshot may be corrupted, ignoring");
    return null;
  }

  return snapshot;
}
