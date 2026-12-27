import * as fs from "node:fs/promises";
import * as path from "node:path";
import { CheckpointManager, SessionStore } from "@rylow/core";
import { generateEventId, type RylowEvent } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import { relativeTime, sessionLabel } from "../../src/interactive/commands/session.js";
import { executeSlashCommand } from "../../src/interactive/commands.js";
import { replayTranscript } from "../../src/interactive/reducer.js";
import { useHarness } from "./harness.js";

const h = useHarness();

async function ev(
  session: SessionStore,
  type: string,
  data: Record<string, unknown>,
): Promise<void> {
  await session.append({
    v: 1,
    id: generateEventId(),
    ts: new Date().toISOString(),
    session: session.sessionId,
    agent: "main",
    type,
    data,
  } as unknown as RylowEvent);
}

async function oldSession(model = "anthropic/claude-sonnet-5-5") {
  const s = await SessionStore.create({ projectRoot: h.ws(), model, mode: "ask" });
  await ev(s, "turn.started", { turnId: "t1" });
  await ev(s, "user.message", { text: "refactor the parser please" });
  await ev(s, "assistant.message", { content: [{ type: "text", text: "Parser refactored." }] });
  await ev(s, "turn.completed", { turnId: "t1", status: "success" });
  await ev(s, "model.switched", { previousModel: model, newModel: "openai/gpt-5" });
  await s.close();
  return s;
}

describe("/resume and /sessions (P13)", () => {
  it("labels sessions as time · first prompt · turns · model", async () => {
    const s = await oldSession();
    const rt = await h.boot();
    const st = h.stateFor(rt, ["__none__"]);
    await executeSlashCommand("/resume", st);
    const item = st.opened[0]?.items.find((i) => i.id === s.sessionId);
    expect(item?.label).toMatch(/^just now · refactor the parser please · 1 turn · openai\/gpt-5$/);
  });

  it("resuming replays the earlier conversation into scrollback", async () => {
    const s = await oldSession();
    const rt = await h.boot();
    const lines: unknown[] = [];
    const st = h.stateFor(rt, [s.sessionId], {
      replay: (events) => {
        const scratch = h.stateFor(rt);
        replayTranscript(scratch, events, { width: 80, rows: 24, theme: undefined } as never);
        lines.push(...scratch.committedLines);
      },
    });
    const res = await executeSlashCommand("/resume", st);
    expect(res.message).toContain("Continuing an earlier chat (1 turn)");
    expect(st.sessionId).toBe(s.sessionId);
    const text = JSON.stringify(lines);
    expect(text).toContain("refactor the parser please");
    expect(text).toContain("Parser refactored.");
  });

  it("/sessions lists real turn counts, not the subagent count", async () => {
    const s = await oldSession();
    const rt = await h.boot();
    const res = await executeSlashCommand("/sessions", h.stateFor(rt));
    expect(res.message).toContain("refactor the parser please");
    expect(res.message).toContain("1 turn");
    // No internal ids on screen.
    expect(res.message).not.toContain(s.sessionId);
    expect(res.message).not.toContain("ses_");
    expect(res.message).not.toContain("Turns: 0");
  });

  it("relativeTime and long prompts are formatted", () => {
    expect(relativeTime(0, 3 * 3600_000)).toBe("3h ago");
    const label = sessionLabel(
      {
        id: "x",
        updatedAt: 0,
        firstPrompt: "a".repeat(80),
        turns: 2,
        model: "m",
      },
      0,
    );
    expect(label).toBe(`just now · ${"a".repeat(49)}… · 2 turns · m`);
  });
});

describe("/undo walks back (P13)", () => {
  it("repeated /undo restores older checkpoints, never the pre-restore snapshot", async () => {
    const rt = await h.boot();
    const cm = new CheckpointManager({
      workspaceRoot: h.ws(),
      checkpointsDir: path.join(h.home(), "cp"),
    });
    const file = path.join(h.ws(), "a.txt");
    await fs.writeFile(file, "v1");
    await cm.createCheckpoint({ reason: "pre-write", description: "before edit 2" });
    await fs.writeFile(file, "v2");
    await cm.createCheckpoint({ reason: "pre-write", description: "before edit 3" });
    await fs.writeFile(file, "v3");

    const st = h.stateFor(rt);
    const r1 = await executeSlashCommand("/undo yes", st, cm);
    expect(await fs.readFile(file, "utf8")).toBe("v2");
    expect(r1.message).toContain("a.txt");
    await executeSlashCommand("/undo yes", st, cm);
    expect(await fs.readFile(file, "utf8")).toBe("v1");
    const r3 = await executeSlashCommand("/undo", st, cm);
    expect(r3.message).toContain("Nothing left to undo");
    expect(await fs.readFile(file, "utf8")).toBe("v1");
  });

  it("/undo list opens a selector and restores the chosen checkpoint", async () => {
    const rt = await h.boot();
    const cm = new CheckpointManager({
      workspaceRoot: h.ws(),
      checkpointsDir: path.join(h.home(), "cp"),
    });
    const file = path.join(h.ws(), "b.txt");
    await fs.writeFile(file, "one");
    const first = await cm.createCheckpoint({ reason: "pre-write", description: "first" });
    await fs.writeFile(file, "two");
    await cm.createCheckpoint({ reason: "pre-write", description: "second" });
    await fs.writeFile(file, "three");

    const st = h.stateFor(rt, [first.id, "yes"]);
    await executeSlashCommand("/undo list", st, cm);
    expect(st.opened[0]?.items).toHaveLength(2);
    // The checkpoint is picked, then one question says what comes back.
    expect(st.opened[1]?.title).toMatch(/^Restore .*?$/);
    expect(await fs.readFile(file, "utf8")).toBe("one");
  });
});
