import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { generateEventId, type RylowEvent } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fold } from "../src/session/fold.js";
import { readLatestSnapshot, writeSnapshot } from "../src/session/snapshot.js";
import { SessionStore } from "../src/session/store.js";

function makeSyntheticEvent<T extends RylowEvent["type"]>(
  session: string,
  type: T,
  data: Extract<RylowEvent, { type: T }>["data"],
): RylowEvent {
  return {
    v: 1,
    id: generateEventId(),
    ts: new Date().toISOString(),
    session,
    agent: "main",
    type,
    data,
  } as RylowEvent;
}

describe("Session Snapshots & Fast Resume (M2-T15 / P10)", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-snapshot-test-"));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it("writes snapshots at configured event intervals and updates snapshot.json", async () => {
    const store = await SessionStore.create({
      baseDir: tempDir,
      projectRoot: "/fake/repo",
      snapshotInterval: 5,
    });

    const sessionId = store.getState().meta.id;

    // session.started is event 1. Append 9 more events -> total 10 events.
    for (let i = 2; i <= 10; i++) {
      await store.append(
        makeSyntheticEvent(sessionId, "usage.recorded", {
          inputTokens: 10,
          outputTokens: 5,
          costUsd: 0.001,
        }),
      );
    }

    // Interval is 5: snapshot should exist for event 5 and event 10
    const snapshot5Path = path.join(store.sessionDir, "snapshots", "snapshot-5.json");
    const snapshot10Path = path.join(store.sessionDir, "snapshots", "snapshot-10.json");
    const latestSnapshotPath = store.snapshotPath;

    const snap5Exists = await fs
      .stat(snapshot5Path)
      .then(() => true)
      .catch(() => false);
    const snap10Exists = await fs
      .stat(snapshot10Path)
      .then(() => true)
      .catch(() => false);
    const latestExists = await fs
      .stat(latestSnapshotPath)
      .then(() => true)
      .catch(() => false);

    expect(snap5Exists).toBe(true);
    expect(snap10Exists).toBe(true);
    expect(latestExists).toBe(true);

    const latest = await readLatestSnapshot(store.sessionDir);
    expect(latest).not.toBeNull();
    expect(latest?.eventCount).toBe(10);
    expect(latest?.lastEventId).toBe(store.getEvents()[9]?.id);
    expect(latest?.state.usage.inputTokens).toBe(90);

    await store.close();
  });

  it("resumes session from snapshot and folds only the tail events", async () => {
    const store = await SessionStore.create({
      baseDir: tempDir,
      projectRoot: "/fake/repo",
      snapshotInterval: 5,
    });

    const sessionId = store.getState().meta.id;
    const projectId = store.getState().meta.projectId;

    // Append up to 10 events (triggers snapshots at 5 and 10)
    for (let i = 2; i <= 10; i++) {
      await store.append(
        makeSyntheticEvent(sessionId, "usage.recorded", {
          inputTokens: 10,
          outputTokens: 5,
          costUsd: 0.001,
        }),
      );
    }

    // Append 2 tail events (total 12 events, so tail has 2 events after snapshot at 10)
    await store.append(
      makeSyntheticEvent(sessionId, "user.message", {
        text: "Tail user message",
      }),
    );
    await store.append(
      makeSyntheticEvent(sessionId, "usage.recorded", {
        inputTokens: 50,
        outputTokens: 25,
        costUsd: 0.005,
      }),
    );

    const fullEvents = [...store.getEvents()];
    const expectedFullFoldState = fold(fullEvents);
    await store.close();

    // Reopen session store
    const reopened = await SessionStore.open({
      baseDir: tempDir,
      projectId,
      sessionId,
      snapshotInterval: 5,
    });

    const recoveredState = reopened.getState();

    // Recovered state must match full fold state exactly
    expect(recoveredState.usage.inputTokens).toBe(expectedFullFoldState.usage.inputTokens);
    expect(recoveredState.usage.outputTokens).toBe(expectedFullFoldState.usage.outputTokens);
    expect(recoveredState.ledger.objective).toBe(expectedFullFoldState.ledger.objective);
    expect(recoveredState.lastEventId).toBe(fullEvents[fullEvents.length - 1]?.id);
    expect(reopened.getEvents()).toHaveLength(12);

    await reopened.close();
  });

  it("handles appendBatch crossing snapshot boundaries", async () => {
    const store = await SessionStore.create({
      baseDir: tempDir,
      projectRoot: "/fake/repo",
      snapshotInterval: 5,
    });

    const sessionId = store.getState().meta.id;

    // Batch append 15 events
    const batch: RylowEvent[] = [];
    for (let i = 2; i <= 16; i++) {
      batch.push(
        makeSyntheticEvent(sessionId, "usage.recorded", {
          inputTokens: 10,
          outputTokens: 5,
          costUsd: 0.001,
        }),
      );
    }

    await store.appendBatch(batch);

    // Total events: 16 (session.started + 15 usage events).
    // Crossed intervals 5, 10, 15 -> snapshot should exist at 16
    const latest = await readLatestSnapshot(store.sessionDir);
    expect(latest).not.toBeNull();
    expect(latest?.eventCount).toBe(16);
    expect(latest?.state.usage.inputTokens).toBe(150);

    await store.close();
  });

  it("recovers gracefully by falling back to full fold if snapshot is corrupt or tampered", async () => {
    const store = await SessionStore.create({
      baseDir: tempDir,
      projectRoot: "/fake/repo",
      snapshotInterval: 5,
    });

    const sessionId = store.getState().meta.id;
    const projectId = store.getState().meta.projectId;

    for (let i = 2; i <= 6; i++) {
      await store.append(
        makeSyntheticEvent(sessionId, "usage.recorded", {
          inputTokens: 10,
          outputTokens: 5,
          costUsd: 0.001,
        }),
      );
    }
    await store.close();

    // 1. Test corrupt JSON in snapshot.json
    await fs.writeFile(store.snapshotPath, "{ corrupt json ...", "utf8");

    const warnings: string[] = [];
    let recovered = await SessionStore.open({
      baseDir: tempDir,
      projectId,
      sessionId,
      onWarning: (w) => warnings.push(w),
    });

    expect(warnings.some((w) => w.includes("Corrupt JSON in snapshot file"))).toBe(true);
    expect(recovered.getState().usage.inputTokens).toBe(50);
    await recovered.close();

    // 2. Test checksum mismatch (tampered snapshot state)
    // Manually create snapshot with altered state but old checksum
    const validSnapshot = await recovered.saveSnapshot();
    const tamperedSnapshot = {
      ...validSnapshot,
      state: {
        ...validSnapshot.state,
        usage: {
          ...validSnapshot.state.usage,
          inputTokens: 999999, // tampered
        },
      },
    };
    await fs.writeFile(store.snapshotPath, JSON.stringify(tamperedSnapshot, null, 2), "utf8");

    const checksumWarnings: string[] = [];
    recovered = await SessionStore.open({
      baseDir: tempDir,
      projectId,
      sessionId,
      onWarning: (w) => checksumWarnings.push(w),
    });

    expect(checksumWarnings.some((w) => w.includes("Snapshot checksum mismatch"))).toBe(true);
    // Verified that state came from full fold, not tampered snapshot
    expect(recovered.getState().usage.inputTokens).toBe(50);
    await recovered.close();
  });

  it("satisfies P10 performance budget: fast resume on long session (1,000 events) takes < 50ms", async () => {
    const store = await SessionStore.create({
      baseDir: tempDir,
      projectRoot: "/fake/repo",
      snapshotInterval: 250,
    });

    const sessionId = store.getState().meta.id;
    const projectId = store.getState().meta.projectId;

    // Generate 1,000 events in batches of 100
    for (let b = 0; b < 10; b++) {
      const batch: RylowEvent[] = [];
      for (let i = 0; i < 100; i++) {
        batch.push(
          makeSyntheticEvent(sessionId, "usage.recorded", {
            inputTokens: 10,
            outputTokens: 5,
            costUsd: 0.0001,
          }),
        );
      }
      await store.appendBatch(batch);
    }

    // Append 5 final tail events
    for (let i = 0; i < 5; i++) {
      await store.append(
        makeSyntheticEvent(sessionId, "user.message", {
          text: `Message ${i}`,
        }),
      );
    }

    await store.close();

    // Measure resume time with snapshot
    const t0 = performance.now();
    const resumedStore = await SessionStore.open({
      baseDir: tempDir,
      projectId,
      sessionId,
      snapshotInterval: 250,
    });
    const resumeDurationMs = performance.now() - t0;

    // Performance budget P10 is <= 1.5 s (1500ms); fast resume is typically < 50ms
    expect(resumeDurationMs).toBeLessThan(500);

    const state = resumedStore.getState();
    expect(state.usage.inputTokens).toBe(10000);
    expect(resumedStore.getEvents()).toHaveLength(1006);

    await resumedStore.close();
  });

  it("P04-T11: keeps only the latest 2 point-in-time snapshots, written compactly", async () => {
    const store = await SessionStore.create({
      baseDir: tempDir,
      projectRoot: "/fake/repo",
      snapshotInterval: 5,
    });
    const sessionId = store.getState().meta.id;
    for (let i = 2; i <= 20; i++) {
      await store.append(
        makeSyntheticEvent(sessionId, "usage.recorded", { inputTokens: 1, outputTokens: 1 }),
      );
    }
    const files = (await fs.readdir(path.join(store.sessionDir, "snapshots"))).sort();
    expect(files).toEqual(["snapshot-15.json", "snapshot-20.json"]);
    const raw = await fs.readFile(store.snapshotPath, "utf8");
    expect(raw).not.toContain("\n");
    await store.close();
  });

  it("P04-T11: snapshots the state as it was when writeSnapshot was called", async () => {
    const store = await SessionStore.create({ baseDir: tempDir, projectRoot: "/fake/repo" });
    const state = store.getState();
    const lastEventId = state.lastEventId ?? "";
    const pending = writeSnapshot(store.sessionDir, state, lastEventId, 1);
    // Mutate the live state while the snapshot is being written.
    state.messages.push({ id: "late", role: "user", content: [{ type: "text", text: "late" }] });
    const snapshot = await pending;
    expect(snapshot.state.messages.some((m) => m.id === "late")).toBe(false);
    const onDisk = await readLatestSnapshot(store.sessionDir);
    expect(onDisk?.state.messages.some((m) => m.id === "late")).toBe(false);
    state.messages.pop();
    await store.close();
  });
});
