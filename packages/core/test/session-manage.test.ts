import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { generateEventId, type RylowEvent } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CheckpointManager } from "../src/session/checkpoints.js";
import { forkSession, pruneSessions, rewindSession } from "../src/session/manage.js";
import { computeProjectId, SessionStore } from "../src/session/store.js";

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-manage-"));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

function ev(session: string, type: string, data: unknown): RylowEvent {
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

async function conversation() {
  const store = await SessionStore.create({ baseDir: dir, projectRoot: dir });
  const sid = store.sessionId;
  const first = ev(sid, "user.message", { text: "first prompt" });
  const second = ev(sid, "user.message", { text: "second prompt" });
  const cp = ev(sid, "checkpoint.created", { checkpointId: "cp_one", gitCommitSha: "abc123" });
  await store.append(first);
  await store.append(ev(sid, "turn.started", {}));
  await store.append(second);
  await store.append(cp);
  await store.close();
  return { sid, first, second, cp };
}

describe("fork and rewind", () => {
  it("forks up to an event into a new session with a new id and leaves the source alone", async () => {
    const { sid, first } = await conversation();
    const fork = await forkSession({
      projectRoot: dir,
      sessionId: sid,
      atEventId: first.id,
      baseDir: dir,
    });
    expect(fork.sessionId).not.toBe(sid);
    const texts = fork
      .getEvents()
      .filter((e) => e.type === "user.message")
      .map((e) => (e.data as { text: string }).text);
    expect(texts).toEqual(["first prompt"]);
    expect(fork.getEvents().every((e) => e.session === fork.sessionId)).toBe(true);
    expect(fork.getEvents().at(-1)?.type).toBe("session.forked");
    await fork.close();

    const source = await SessionStore.open({
      baseDir: dir,
      projectId: computeProjectId(dir),
      sessionId: sid,
    });
    expect(source.getEvents().filter((e) => e.type === "user.message")).toHaveLength(2);
    await source.close();
  });

  it("rewinds to a prompt and restores files when a checkpoint manager is given", async () => {
    const { sid } = await conversation();
    const restored: string[] = [];
    const res = await rewindSession({
      projectRoot: dir,
      sessionId: sid,
      userTurn: 2,
      baseDir: dir,
      checkpointManager: {
        restoreCheckpoint: async (id: string) => {
          restored.push(id);
          return {} as never;
        },
      },
    });
    expect(res.prompt).toBe("second prompt");
    expect(restored).toEqual(["abc123"]);
    expect(res.restoredCheckpointId).toBe("cp_one");
    expect(res.note).toContain("put the files back");
    const texts = res.session
      .getEvents()
      .filter((e) => e.type === "user.message")
      .map((e) => (e.data as { text: string }).text);
    expect(texts).toEqual(["first prompt"]);
    await res.session.close();
  });

  it("says so when only the conversation can be rewound", async () => {
    const { sid } = await conversation();
    const res = await rewindSession({
      projectRoot: dir,
      sessionId: sid,
      userTurn: 2,
      baseDir: dir,
    });
    expect(res.note).toContain("conversation only");
    expect(res.restoredCheckpointId).toBeUndefined();
    await res.session.close();
    await expect(
      rewindSession({ projectRoot: dir, sessionId: sid, userTurn: 9, baseDir: dir }),
    ).rejects.toThrow(/not in this session/);
  });
});

describe("session retention", () => {
  const openStores: SessionStore[] = [];
  afterEach(async () => {
    for (const s of openStores.splice(0)) await s.close();
  });

  async function aged(daysOld: number, text: string, locked = false): Promise<string> {
    const store = await SessionStore.create({ baseDir: dir, projectRoot: dir });
    await store.append(ev(store.sessionId, "user.message", { text }));
    if (!locked) await store.close();
    const when = new Date(Date.now() - daysOld * 86_400_000);
    await fs.utimes(store.eventsPath, when, when);
    if (locked) openStores.push(store);
    return store.sessionId;
  }

  it("removes old sessions, keeps new, current and locked ones", async () => {
    const old = await aged(45, "old");
    const recent = await aged(2, "recent");
    const current = await aged(60, "current");
    const lockedId = await aged(90, "locked", true);
    const res = await pruneSessions({ baseDir: dir, retentionDays: 30, keepSessionIds: [current] });
    expect(res.removed).toEqual([old]);
    const proj = path.join(dir, computeProjectId(dir));
    const left = await fs.readdir(proj);
    expect(left.sort()).toEqual([recent, current, lockedId].sort());
  });

  it("removes the oldest sessions while the total is over the size limit", async () => {
    const a = await aged(5, "a".repeat(400_000));
    const b = await aged(4, "b".repeat(400_000));
    const c = await aged(3, "c".repeat(400_000));
    const res = await pruneSessions({ baseDir: dir, retentionDays: 30, maxTotalMb: 1 });
    expect(res.removed).toEqual([a]);
    const left = await fs.readdir(path.join(dir, computeProjectId(dir)));
    expect(left.sort()).toEqual([b, c].sort());
  });
});

describe("checkpoint retention", () => {
  it("drops checkpoints older than retentionDays but keeps the newest working", async () => {
    const work = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-cpret-"));
    const shadow = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-cpret-git-"));
    try {
      const make = (retentionDays?: number) =>
        new CheckpointManager({
          workspaceRoot: work,
          checkpointsDir: shadow,
          projectId: "p",
          retentionDays,
        });
      const m = make();
      const ids: string[] = [];
      for (let i = 1; i <= 3; i++) {
        await fs.writeFile(path.join(work, "f.txt"), `v${i}\n`);
        const cp = await m.createCheckpoint({ reason: "user", description: `c${i}` });
        ids.push(cp.gitCommitSha);
      }
      await new Promise((r) => setTimeout(r, 1500));
      const tiny = make(1e-9);
      await tiny.prune();
      const left = await make().listCheckpoints();
      expect(left).toHaveLength(1);
      expect(left[0]?.gitCommitSha).toBe(ids[2]);
      await fs.writeFile(path.join(work, "f.txt"), "changed\n");
      await make().restoreCheckpoint(ids[2] ?? "");
      expect(await fs.readFile(path.join(work, "f.txt"), "utf8")).toBe("v3\n");
    } finally {
      await fs.rm(work, { recursive: true, force: true });
      await fs.rm(shadow, { recursive: true, force: true });
    }
  });
});
