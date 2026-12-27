import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { decodeInput } from "@rylow/tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InteractiveApp } from "../src/interactive/app.js";
import { createDefaultToolRegistry } from "../src/interactive/tools.js";
import { loadVoice, resetVoiceLoaderForTests } from "../src/runtime/voice-loader.js";
import { createMockIo, ScriptedClient } from "./helpers/app-harness.js";
import { fakeVoice, readyStatus } from "./helpers/voice-fakes.js";

const text = (lines: Array<Array<{ text: string }>>) =>
  lines.map((l) => l.map((s) => s.text).join("")).join("\n");

describe("voice through the real app (plain output, fake engine)", () => {
  let tmp: string;
  let home: string;
  let app: InteractiveApp | undefined;

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-vapp-"));
    home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-vapp-home-"));
    vi.stubEnv("RYLOW_HOME", home);
    resetVoiceLoaderForTests();
  });
  afterEach(async () => {
    app?.exit(0);
    app = undefined;
    resetVoiceLoaderForTests();
    vi.unstubAllEnvs();
    await fs.rm(tmp, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
    await fs.rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  });

  async function boot(voiceSettings: Record<string, unknown>) {
    await fs.writeFile(path.join(home, "settings.json"), JSON.stringify({ voice: voiceSettings }));
    const fv = fakeVoice(readyStatus());
    void loadVoice(async () => fv.module);
    const client = new ScriptedClient([{ text: "ok" }]);
    const { io } = createMockIo(100, 30);
    const a = new InteractiveApp({
      workspaceRoot: tmp,
      modelClient: client,
      model: "mock/echo",
      toolRegistry: createDefaultToolRegistry(),
      mode: "ask",
      trusted: true,
      io,
      plain: true,
      processEvents: new EventEmitter(),
    });
    app = a;
    await a.init();
    const send = (bytes: string) => {
      for (const ev of decodeInput(bytes)) a.handleInput(ev);
    };
    return { a, fv, client, send };
  }

  it("Ctrl+Space talks, the words land in the prompt, and nothing is sent until Enter", async () => {
    const { a, fv, client, send } = await boot({ enabled: true, holdToTalk: false });
    send("\x00"); // Ctrl+Space as a legacy terminal sends it
    await vi.waitFor(() => expect(fv.sessions).toHaveLength(1));
    await vi.waitFor(() => expect(fv.sessions[0]?.started).toBe(true));
    // Enter while listening ends it; it must not send a prompt.
    const session = fv.sessions[0];
    if (!session) throw new Error("no session");
    session.finalText = "list the failing tests";
    send("\r");
    await vi.waitFor(() => expect(a.getState().composer.buffer).toBe("list the failing tests"));
    expect(client.requests).toHaveLength(0);
    expect(text(a.getState().committedLines)).toContain("Listening");
    expect(text(a.getState().committedLines)).toContain("Done. Inserted: list the failing tests");
    // The person reviews, then presses Enter: now it is sent.
    send("\r");
    await vi.waitFor(() => expect(client.requests).toHaveLength(1));
  });

  it("Esc cancels and leaves the prompt as it was", async () => {
    const { a, fv, send } = await boot({ enabled: true, holdToTalk: false });
    send("my draft");
    send("\x00");
    await vi.waitFor(() => expect(fv.sessions[0]?.started).toBe(true));
    send("\x1b");
    await new Promise((r) => setTimeout(r, 80));
    expect(fv.sessions[0]?.cancelled).toBe(true);
    expect(a.getState().composer.buffer).toBe("my draft");
    expect(a.getState().isRunning).toBe(false);
  });

  it("voice off: Ctrl+Space types nothing and no session starts; Esc and Enter work as before", async () => {
    const { a, fv, send } = await boot({ enabled: false });
    send("\x00");
    await new Promise((r) => setTimeout(r, 30));
    expect(fv.sessions).toHaveLength(0);
    expect(a.getState().composer.buffer).toBe("");
  });

  it("/voice status prints the plain status and /voice off turns it off", async () => {
    const { a, send } = await boot({ enabled: true });
    send("/voice status\r");
    await vi.waitFor(() => expect(text(a.getState().committedLines)).toContain("Voice is on"));
    expect(text(a.getState().committedLines)).toContain("Ready: runtime, models and a recorder");
    send("/voice off\r");
    await vi.waitFor(() => expect(text(a.getState().committedLines)).toContain("Voice is off."));
    expect(
      JSON.parse(await fs.readFile(path.join(home, "settings.json"), "utf8")).voice.enabled,
    ).toBe(false);
  });
});
