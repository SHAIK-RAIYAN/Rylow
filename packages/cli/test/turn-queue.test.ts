import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { ToolRegistry } from "@rylow/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InteractiveApp } from "../src/interactive/app.js";
import { buildFrame } from "../src/interactive/reducer.js";
import { createMockIo, ScriptedClient } from "./helpers/app-harness.js";

describe("one turn at a time (P04-T05)", () => {
  let tmpDir: string;
  let app: InteractiveApp | undefined;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-queue-"));
  });

  afterEach(async () => {
    app?.exit(0);
    app = undefined;
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  async function startApp(client: ScriptedClient): Promise<InteractiveApp> {
    const { io } = createMockIo();
    app = new InteractiveApp({
      workspaceRoot: tmpDir,
      modelClient: client,
      model: "mock/echo",
      toolRegistry: new ToolRegistry(),
      mode: "ask",
      trusted: true,
      io,
      plain: true,
    });
    await app.init();
    return app;
  }

  it("queues a prompt sent mid-turn and runs it after, never two runs at once", async () => {
    const client = new ScriptedClient([
      { text: "first answer", delayMs: 100 },
      { text: "second answer", delayMs: 100 },
    ]);
    const a = await startApp(client);

    const first = a.runTurn("first prompt");
    const second = a.runTurn("second prompt");
    expect(a.getState().queuedPrompts).toEqual(["second prompt"]);
    // The queue is shown above the composer, not written into the scrollback.
    const committed = a
      .getState()
      .committedLines.map((l) => l.map((s) => s.text).join(""))
      .join("\n");
    expect(committed).not.toContain("second prompt");
    const live = buildFrame(a.getState(), a.renderContext())
      .live.map((l) => l.map((s) => s.text).join(""))
      .join("\n");
    expect(live).toContain("Queued: second prompt");

    await Promise.all([first, second]);
    expect(client.maxActive).toBe(1);
    expect(client.requests).toHaveLength(2);
    const userMessages = a
      .getState()
      .session.getEvents()
      .filter((e) => e.type === "user.message")
      .map((e) => (e.type === "user.message" ? e.data.text : ""));
    expect(userMessages).toEqual(["first prompt", "second prompt"]);
    expect(a.getState().queuedPrompts).toEqual([]);
  });

  it("blocks session-changing slash commands while a turn runs, allows /help", async () => {
    const client = new ScriptedClient([{ text: "slow answer", delayMs: 100 }]);
    const a = await startApp(client);
    const submit = (text: string) =>
      (a as unknown as { handleSubmission(t: string): Promise<void> }).handleSubmission(text);

    const turn = a.runTurn("work");
    const before = a.getState().committedLines.length;
    await submit("/new");
    const blocked = a
      .getState()
      .committedLines.slice(before)
      .map((l) => l[0]?.text);
    expect(blocked).toContain("Finish or interrupt (Esc) the current turn first.");
    expect(a.getState().sessionId).toBe(a.getState().session.sessionId);

    const beforeHelp = a.getState().committedLines.length;
    await submit("/help");
    const helpLines = a
      .getState()
      .committedLines.slice(beforeHelp)
      .map((l) => l[0]?.text);
    expect(helpLines).not.toContain("Finish or interrupt (Esc) the current turn first.");
    expect(helpLines.length).toBeGreaterThan(0);
    await turn;
  });
});
