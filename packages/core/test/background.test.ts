import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import process from "node:process";
import { generateEventId, type RylowEvent } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  isProcessAlive,
  readBackgroundMeta,
  tailSessionEvents,
  writeBackgroundMeta,
} from "../src/session/background.js";

describe("Background Session & Tailing (M4-T13)", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-bg-test-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("reads and writes background.json metadata atomically", async () => {
    const meta = await readBackgroundMeta(tmpDir);
    expect(meta).toBeNull();

    await writeBackgroundMeta(tmpDir, {
      pid: 12345,
      sessionId: "ses_abc123",
      projectId: "proj_xyz789",
      prompt: "test background task",
      startedAt: new Date().toISOString(),
      status: "running",
      logPath: path.join(tmpDir, "background.log"),
    });

    const readBack = await readBackgroundMeta(tmpDir);
    expect(readBack).not.toBeNull();
    expect(readBack?.pid).toBe(12345);
    expect(readBack?.sessionId).toBe("ses_abc123");
    expect(readBack?.status).toBe("running");
  });

  it("accurately detects process aliveness", () => {
    expect(isProcessAlive(process.pid)).toBe(true);
    expect(isProcessAlive(0)).toBe(false);
    expect(isProcessAlive(-1)).toBe(false);
    expect(isProcessAlive(99999999)).toBe(false);
  });

  it("tails newly appended session events and terminates on session.ended", async () => {
    const eventsPath = path.join(tmpDir, "events.jsonl");
    const captured: RylowEvent[] = [];

    const event1: RylowEvent = {
      v: 1,
      id: generateEventId(),
      ts: new Date().toISOString(),
      session: "ses_test",
      agent: "main",
      type: "turn.started",
      data: { turnId: "turn_1" },
    };

    const event2: RylowEvent = {
      v: 1,
      id: generateEventId(),
      ts: new Date().toISOString(),
      session: "ses_test",
      agent: "main",
      type: "turn.completed",
      data: { turnId: "turn_1" },
    };

    const event3: RylowEvent = {
      v: 1,
      id: generateEventId(),
      ts: new Date().toISOString(),
      session: "ses_test",
      agent: "main",
      type: "session.ended",
      data: { reason: "done" },
    };

    // Start background file writer that appends with delays
    setTimeout(async () => {
      await fs.appendFile(eventsPath, `${JSON.stringify(event1)}\n`);
      await new Promise((r) => setTimeout(r, 60));
      await fs.appendFile(eventsPath, `${JSON.stringify(event2)}\n`);
      await new Promise((r) => setTimeout(r, 60));
      await fs.appendFile(eventsPath, `${JSON.stringify(event3)}\n`);
    }, 20);

    const result = await tailSessionEvents(
      eventsPath,
      (ev) => {
        captured.push(ev);
      },
      { pollIntervalMs: 20, timeoutMs: 3000 },
    );

    expect(result.stoppedReason).toBe("completed");
    expect(result.eventsCount).toBe(3);
    expect(captured.map((c) => c.type)).toEqual([
      "turn.started",
      "turn.completed",
      "session.ended",
    ]);
  });

  it("handles partial chunk line splits correctly during tailing", async () => {
    const eventsPath = path.join(tmpDir, "events.jsonl");
    const captured: RylowEvent[] = [];

    const event: RylowEvent = {
      v: 1,
      id: generateEventId(),
      ts: new Date().toISOString(),
      session: "ses_test",
      agent: "main",
      type: "turn.started",
      data: { turnId: "split_turn" },
    };
    const json = JSON.stringify(event);
    const half1 = json.slice(0, 20);
    const half2 = `${json.slice(20)}\n`;

    const endEvent: RylowEvent = {
      v: 1,
      id: generateEventId(),
      ts: new Date().toISOString(),
      session: "ses_test",
      agent: "main",
      type: "session.ended",
      data: { reason: "done" },
    };

    setTimeout(async () => {
      await fs.appendFile(eventsPath, half1);
      await new Promise((r) => setTimeout(r, 50));
      await fs.appendFile(eventsPath, half2);
      await new Promise((r) => setTimeout(r, 50));
      await fs.appendFile(eventsPath, `${JSON.stringify(endEvent)}\n`);
    }, 20);

    const result = await tailSessionEvents(
      eventsPath,
      (ev) => {
        captured.push(ev);
      },
      { pollIntervalMs: 20, timeoutMs: 3000 },
    );

    expect(result.stoppedReason).toBe("completed");
    expect(result.eventsCount).toBe(2);
    expect(captured[0]?.type).toBe("turn.started");
    expect(captured[0]?.data).toMatchObject({ turnId: "split_turn" });
  });
});
