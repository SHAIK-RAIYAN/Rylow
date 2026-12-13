import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { generateEventId, type RylowEvent } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { computeProjectId, isFsyncBoundary, SessionStore } from "../src/session/store.js";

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

describe("SessionStore (JSONL append, fsync policy, crash resilience)", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-session-test-"));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it("computes deterministic project ID as 16-char hex sha256 of resolved path", () => {
    const id1 = computeProjectId(tempDir);
    const id2 = computeProjectId(path.resolve(tempDir));
    expect(id1).toHaveLength(16);
    expect(id1).toBe(id2);
  });

  it("creates a new session with initial session.started event and meta.json", async () => {
    const store = await SessionStore.create({
      baseDir: tempDir,
      projectRoot: "/fake/repo",
      model: "claude-3-5-sonnet",
      mode: "ask",
      title: "My coding task",
    });

    const state = store.getState();
    expect(state.meta.title).toBe("My coding task");
    expect(state.meta.status).toBe("active");
    expect(state.model.main).toBe("claude-3-5-sonnet");
    expect(store.getEvents()).toHaveLength(1);
    expect(store.getEvents()[0]?.type).toBe("session.started");

    // Verify files on disk
    const eventsContent = await fs.readFile(store.eventsPath, "utf8");
    expect(eventsContent).toContain("session.started");

    const metaContent = JSON.parse(await fs.readFile(store.metaPath, "utf8"));
    expect(metaContent.title).toBe("My coding task");
    expect(metaContent.id).toBe(state.meta.id);

    await store.close();
  });

  it("recognizes durability fsync boundaries", () => {
    expect(isFsyncBoundary("turn.completed")).toBe(true);
    expect(isFsyncBoundary("tool.completed")).toBe(true);
    expect(isFsyncBoundary("checkpoint.created")).toBe(true);
    expect(isFsyncBoundary("agent.completed")).toBe(true);
    expect(isFsyncBoundary("session.ended")).toBe(true);

    expect(isFsyncBoundary("user.message")).toBe(false);
    expect(isFsyncBoundary("assistant.message")).toBe(false);
    expect(isFsyncBoundary("tool.started")).toBe(false);
    expect(isFsyncBoundary("usage.recorded")).toBe(false);
  });

  it("measures performance budgets: P21 (buffered append <= 1ms) and P22 (fsync append <= 20ms)", async () => {
    const store = await SessionStore.create({
      baseDir: tempDir,
      projectRoot: "/fake/repo",
    });

    const sessionId = store.getState().meta.id;

    // P21: Buffered append latency
    const t0 = performance.now();
    for (let i = 0; i < 50; i++) {
      await store.append(
        makeSyntheticEvent(sessionId, "usage.recorded", {
          inputTokens: 10,
          outputTokens: 5,
          costUsd: 0.0001,
        }),
      );
    }
    const bufferedAvgMs = (performance.now() - t0) / 50;

    // Budget P21 is <= 1 ms; fail threshold is > 5 ms
    expect(bufferedAvgMs).toBeLessThan(5);

    // P22: fsync durability append
    const tFsync0 = performance.now();
    await store.append(
      makeSyntheticEvent(sessionId, "turn.completed", {
        turnId: "turn_01",
        status: "success",
      }),
    );
    const fsyncMs = performance.now() - tFsync0;

    // Budget P22 is <= 20 ms on SSD; fail threshold is > 100 ms
    expect(fsyncMs).toBeLessThan(100);

    await store.close();
  });

  it("stores and retrieves large artifacts content-addressed by SHA256", async () => {
    const store = await SessionStore.create({
      baseDir: tempDir,
      projectRoot: "/fake/repo",
    });

    const payload = "large artifact data ".repeat(1000);
    const ref = await store.saveArtifact(payload);
    expect(ref).toMatch(/^sha256:[a-f0-9]{64}$/);

    const retrieved = await store.readArtifact(ref);
    expect(retrieved.toString("utf8")).toBe(payload);

    await store.close();
  });

  it("PS-2 Crash Simulation: ignores truncated tail line on load with warning and preserves prior events", async () => {
    const store = await SessionStore.create({
      baseDir: tempDir,
      projectRoot: "/fake/repo",
    });
    const sessionId = store.getState().meta.id;
    const projectId = store.getState().meta.projectId;

    await store.append(
      makeSyntheticEvent(sessionId, "user.message", {
        text: "First valid message",
      }),
    );
    await store.append(
      makeSyntheticEvent(sessionId, "turn.completed", {
        turnId: "turn_01",
        status: "success",
      }),
    );
    await store.close();

    // Simulate crash truncation: append half a JSON line without newline or closing brace
    await fs.appendFile(
      store.eventsPath,
      '{"v":1,"id":"evt_crash123","ts":"2026-11-21T18:00:00.000Z","session":"' +
        sessionId +
        '","agent":"main","type":"tool.started","data":{"callId":"call_unfi',
      "utf8",
    );

    const warnings: string[] = [];
    const recoveredStore = await SessionStore.open({
      baseDir: tempDir,
      projectId,
      sessionId,
      onWarning: (w) => warnings.push(w),
    });

    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("Ignoring truncated tail line in events.jsonl");

    // All events prior to the crash are completely preserved and folded
    const state = recoveredStore.getState();
    expect(state.meta.status).toBe("active");
    expect(state.ledger.objective).toBe("First valid message");
    // session.started + user.message + turn.completed, then the repair warning (P04-T02)
    expect(recoveredStore.getEvents().map((e) => e.type)).toEqual([
      "session.started",
      "user.message",
      "turn.completed",
      "error.raised",
    ]);

    await recoveredStore.close();
  });

  it("P04-T02: truncates a torn tail so the next append survives a reopen", async () => {
    const store = await SessionStore.create({ baseDir: tempDir, projectRoot: "/fake/repo" });
    const sessionId = store.getState().meta.id;
    const projectId = store.getState().meta.projectId;
    await store.append(makeSyntheticEvent(sessionId, "user.message", { text: "valid line" }));
    await store.close();

    await fs.appendFile(store.eventsPath, '{"v":1,"id":"evt_torn","ts":"2026-11-', "utf8");

    const reopened = await SessionStore.open({ baseDir: tempDir, projectId, sessionId });
    const appended = makeSyntheticEvent(sessionId, "user.message", { text: "after crash" });
    await reopened.append(appended);
    await reopened.close();

    const raw = await fs.readFile(store.eventsPath, "utf8");
    expect(raw).not.toContain("evt_torn");
    expect(raw.endsWith("\n")).toBe(true);

    const warnings: string[] = [];
    const again = await SessionStore.open({
      baseDir: tempDir,
      projectId,
      sessionId,
      onWarning: (w) => warnings.push(w),
    });
    expect(warnings).toEqual([]);
    expect(again.getEvents().map((e) => e.id)).toContain(appended.id);
    const repair = again.getEvents().find((e) => e.type === "error.raised");
    expect(repair?.type === "error.raised" && repair.data.severity).toBe("warning");
    await again.close();
  });

  it("P04-T02: keeps a complete last event that only lacks its newline", async () => {
    const store = await SessionStore.create({ baseDir: tempDir, projectRoot: "/fake/repo" });
    const sessionId = store.getState().meta.id;
    const projectId = store.getState().meta.projectId;
    await store.close();
    const complete = makeSyntheticEvent(sessionId, "user.message", { text: "no newline" });
    await fs.appendFile(store.eventsPath, JSON.stringify(complete), "utf8");

    const reopened = await SessionStore.open({ baseDir: tempDir, projectId, sessionId });
    const next = makeSyntheticEvent(sessionId, "user.message", { text: "next" });
    await reopened.append(next);
    await reopened.close();

    const again = await SessionStore.open({ baseDir: tempDir, projectId, sessionId });
    const ids = again.getEvents().map((e) => e.id);
    expect(ids).toContain(complete.id);
    expect(ids).toContain(next.id);
    expect(again.getEvents().some((e) => e.type === "error.raised")).toBe(false);
    await again.close();
  });

  it("skips corrupt JSON line in middle of file with warning and continues loading", async () => {
    const store = await SessionStore.create({
      baseDir: tempDir,
      projectRoot: "/fake/repo",
    });
    const sessionId = store.getState().meta.id;
    const projectId = store.getState().meta.projectId;

    await store.append(
      makeSyntheticEvent(sessionId, "user.message", {
        text: "First valid message",
      }),
    );
    await store.close();

    // Read lines, inject corrupt middle line, and write back
    const content = await fs.readFile(store.eventsPath, "utf8");
    const validNextEvent = JSON.stringify(
      makeSyntheticEvent(sessionId, "user.message", {
        text: "Second valid message after corrupt line",
      }),
    );
    const corruptedContent = `${content}NOT_VALID_JSON_AT_ALL\n${validNextEvent}\n`;
    await fs.writeFile(store.eventsPath, corruptedContent, "utf8");

    const warnings: string[] = [];
    const recoveredStore = await SessionStore.open({
      baseDir: tempDir,
      projectId,
      sessionId,
      onWarning: (w) => warnings.push(w),
    });

    expect(warnings.some((w) => w.includes("Skipping corrupt line"))).toBe(true);

    const events = recoveredStore.getEvents();
    expect(events).toHaveLength(3); // session.started, first user.message, second user.message
    expect(events[2]?.type).toBe("user.message");

    await recoveredStore.close();
  });
});
