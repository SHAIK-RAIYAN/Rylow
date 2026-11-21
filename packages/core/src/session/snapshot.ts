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
  const snapshotsDir = path.join(sessionDir, "snapshots");
  await fs.mkdir(snapshotsDir, { recursive: true });

  const checksum = computeSnapshotChecksum(state, lastEventId, eventCount);
  const snapshot: SessionSnapshot = {
    version: 1,
    sessionId: state.meta.id,
    projectId: state.meta.projectId,
    lastEventId,
    eventCount,
    checksum,
    state: JSON.parse(JSON.stringify(state)),
    createdAt: new Date().toISOString(),
  };

  const payload = JSON.stringify(snapshot, null, 2);

  // 1. Write point-in-time snapshot file
  const historyPath = path.join(snapshotsDir, `snapshot-${eventCount}.json`);
  await fs.writeFile(historyPath, payload, "utf8");

  // 2. Write latest snapshot.json atomically via .tmp file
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
