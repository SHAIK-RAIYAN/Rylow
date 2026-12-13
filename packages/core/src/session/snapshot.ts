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

/** Point-in-time snapshot files kept in snapshots/ (older ones are deleted). */
const SNAPSHOT_HISTORY = 2;

/**
 * Atomically writes a snapshot file to the session directory.
 * The state is copied before the first await, so events appended while the
 * files are written cannot leak into a snapshot labelled with an older
 * lastEventId. Writes to a temporary file first, then atomically renames it.
 */
export async function writeSnapshot(
  sessionDir: string,
  state: SessionState,
  lastEventId: string,
  eventCount: number,
): Promise<SessionSnapshot> {
  const stateCopy = JSON.parse(JSON.stringify(state)) as SessionState;
  const snapshot: SessionSnapshot = {
    version: 1,
    sessionId: stateCopy.meta.id,
    projectId: stateCopy.meta.projectId,
    lastEventId,
    eventCount,
    checksum: computeSnapshotChecksum(stateCopy, lastEventId, eventCount),
    state: stateCopy,
    createdAt: new Date().toISOString(),
  };
  const payload = JSON.stringify(snapshot);

  // 1. Write point-in-time snapshot file
  const snapshotsDir = path.join(sessionDir, "snapshots");
  await fs.mkdir(snapshotsDir, { recursive: true });
  await fs.writeFile(path.join(snapshotsDir, `snapshot-${eventCount}.json`), payload, "utf8");

  // 2. Write latest snapshot.json atomically via .tmp file
  const latestPath = path.join(sessionDir, "snapshot.json");
  const tmpPath = path.join(sessionDir, `snapshot.json.tmp.${Date.now()}`);

  await fs.writeFile(tmpPath, payload, "utf8");
  await fs.rename(tmpPath, latestPath);

  await pruneSnapshotHistory(snapshotsDir);
  return snapshot;
}

/** Deletes all but the newest SNAPSHOT_HISTORY point-in-time snapshot files. */
async function pruneSnapshotHistory(snapshotsDir: string): Promise<void> {
  const counts = (await fs.readdir(snapshotsDir))
    .map((name) => /^snapshot-(\d+)\.json$/.exec(name)?.[1])
    .filter((n): n is string => n !== undefined)
    .map(Number)
    .sort((x, y) => y - x);
  for (const count of counts.slice(SNAPSHOT_HISTORY)) {
    await fs.rm(path.join(snapshotsDir, `snapshot-${count}.json`), { force: true });
  }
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
