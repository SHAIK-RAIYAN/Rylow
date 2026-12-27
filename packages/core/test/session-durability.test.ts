import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { generateEventId, type RylowEvent } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionLockedError, sessionLockPath } from "../src/session/lock.js";
import { SessionStore } from "../src/session/store.js";

function userMessage(session: string, text: string): RylowEvent {
  return {
    v: 1,
    id: generateEventId(),
    ts: new Date().toISOString(),
    session,
    agent: "main",
    type: "user.message",
    data: { text },
  } as RylowEvent;
}

describe("session durability", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-dur-"));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("writes a non-boundary event to disk before append resolves", async () => {
    const store = await SessionStore.create({ baseDir: dir, projectRoot: "/x" });
    await store.append(userMessage(store.sessionId, "hello durable"));
    const raw = await fs.readFile(store.eventsPath, "utf8");
    expect(raw).toContain("hello durable");
    await store.close();
  });

  it("redacts secrets in the file but keeps them valid JSON", async () => {
    const secret = `sk-ant-api03-${"A1b2C3d4E5".repeat(8)}`;
    const store = await SessionStore.create({ baseDir: dir, projectRoot: "/x" });
    await store.append(userMessage(store.sessionId, `my key is ${secret} ok`));
    const raw = await fs.readFile(store.eventsPath, "utf8");
    expect(raw).not.toContain(secret);
    for (const line of raw.trim().split("\n")) JSON.parse(line);
    await store.close();
  });

  it("refuses a second writer while a live process holds the lock", async () => {
    const store = await SessionStore.create({ baseDir: dir, projectRoot: "/x" });
    const lock = sessionLockPath(store.sessionDir);
    await store.close();
    await fs.writeFile(
      lock,
      JSON.stringify({ pid: process.ppid, host: os.hostname(), startedAt: "now" }),
    );
    const projectId = path.basename(path.dirname(store.sessionDir));
    await expect(
      SessionStore.open({ baseDir: dir, projectId, sessionId: store.sessionId }),
    ).rejects.toBeInstanceOf(SessionLockedError);
  });

  it("takes over a lock left by a dead process and removes it on close", async () => {
    const store = await SessionStore.create({ baseDir: dir, projectRoot: "/x" });
    const projectId = path.basename(path.dirname(store.sessionDir));
    await store.close();
    await fs.writeFile(
      sessionLockPath(store.sessionDir),
      JSON.stringify({ pid: 2 ** 22 + 12345, host: os.hostname(), startedAt: "then" }),
    );
    const again = await SessionStore.open({ baseDir: dir, projectId, sessionId: store.sessionId });
    await again.close();
    await expect(fs.stat(sessionLockPath(store.sessionDir))).rejects.toThrow();
  });

  it("keeps a complete but unreadable (newer schema) tail event on open", async () => {
    const store = await SessionStore.create({ baseDir: dir, projectRoot: "/x" });
    const projectId = path.basename(path.dirname(store.sessionDir));
    await store.close();
    const future = JSON.stringify({ v: 99, id: "x", type: "from.the.future", data: {} });
    await fs.appendFile(store.eventsPath, future);
    const again = await SessionStore.open({ baseDir: dir, projectId, sessionId: store.sessionId });
    await again.close();
    expect(await fs.readFile(store.eventsPath, "utf8")).toContain("from.the.future");
  });

  it("keeps lines buffered when a write fails and writes them on the next flush", async () => {
    const warnings: string[] = [];
    const store = await SessionStore.create({
      baseDir: dir,
      projectRoot: "/x",
      onWarning: (m) => warnings.push(m),
    });
    // biome-ignore lint/suspicious/noExplicitAny: reach the private handle to inject a failure
    const handle = (store as any).fileHandle as { write: (b: string) => Promise<unknown> };
    const realWrite = handle.write.bind(handle);
    let fail = true;
    handle.write = async (b: string) => {
      if (fail) throw new Error("disk full");
      return realWrite(b);
    };
    await store.append(userMessage(store.sessionId, "first-after-failure"));
    expect(warnings.some((w) => w.includes("disk full"))).toBe(true);
    fail = false;
    await store.append(userMessage(store.sessionId, "second"));
    const raw = await fs.readFile(store.eventsPath, "utf8");
    expect(raw).toContain("first-after-failure");
    expect(raw.indexOf("first-after-failure")).toBeLessThan(raw.indexOf("second"));
    await store.close();
  });

  it("writes meta.json atomically with no temp file left behind", async () => {
    const store = await SessionStore.create({ baseDir: dir, projectRoot: "/x" });
    await store.fsync();
    JSON.parse(await fs.readFile(store.metaPath, "utf8"));
    expect((await fs.readdir(store.sessionDir)).filter((f) => f.includes(".tmp."))).toEqual([]);
    await store.close();
  });
});

describe("session picker and latest session", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-pick-"));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  async function session(text: string | null): Promise<string> {
    const store = await SessionStore.create({ baseDir: dir, projectRoot: dir });
    if (text) await store.append(userMessage(store.sessionId, text));
    await store.close();
    return store.sessionId;
  }

  it("lists newest first, honours the limit and skips empty sessions", async () => {
    const { listProjectSessions, resolveLatestSessionId } = await import(
      "../src/session/resume.js"
    );
    const a = await session("first");
    await new Promise((r) => setTimeout(r, 15));
    const b = await session("second");
    await new Promise((r) => setTimeout(r, 15));
    await session(null); // opened and quit: nothing to resume
    const rows = await listProjectSessions(dir, { baseDir: dir, limit: 1 });
    expect(rows.map((r) => r.id)).toEqual([b]);
    const all = await listProjectSessions(dir, { baseDir: dir });
    expect(all.map((r) => r.id)).toEqual([b, a]);
    expect(await resolveLatestSessionId(dir, dir)).toBe(b);
  });
});

describe("resume correctness", () => {
  it("does not report a call as interrupted when its result line is unreadable, and restores the latest mode", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-res-"));
    try {
      const { resumeSession } = await import("../src/session/resume.js");
      const store = await SessionStore.create({ baseDir: dir, projectRoot: dir, mode: "yolo" });
      const sid = store.sessionId;
      const ev = (type: string, data: unknown) =>
        ({
          v: 1,
          id: generateEventId(),
          ts: new Date().toISOString(),
          session: sid,
          agent: "main",
          type,
          data,
        }) as RylowEvent;
      await store.append(
        ev("assistant.message", {
          content: [{ type: "tool_call", id: "call_1", name: "read_file", input: {} }],
        }),
      );
      await store.append(ev("mode.changed", { previousMode: "yolo", newMode: "ask" }));
      await store.close();
      // A result written by a newer Rylow: valid JSON, unknown shape.
      await fs.appendFile(
        store.eventsPath,
        `${JSON.stringify({ ...ev("tool.completed", {}), v: 1, data: { callId: "call_1", surprise: 1 } })}\n`,
      );
      const res = await resumeSession({ projectRoot: dir, baseDir: dir, sessionId: sid });
      expect(res.interruptedToolCalls).toEqual([]);
      expect(res.session.getState().mode).toBe("ask");
      await res.session.close();
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
