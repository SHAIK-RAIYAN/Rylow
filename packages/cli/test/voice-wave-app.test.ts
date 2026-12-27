import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { decodeInput } from "@rylow/tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createVirtualTerm } from "../../tui/test/helpers/virtual-term.js";
import { InteractiveApp } from "../src/interactive/app.js";
import { createDefaultToolRegistry } from "../src/interactive/tools.js";
import { loadVoice, resetVoiceLoaderForTests } from "../src/runtime/voice-loader.js";
import { ScriptedClient } from "./helpers/app-harness.js";
import { type FakeVoice, fakeVoice, readyStatus } from "./helpers/voice-fakes.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const BRAILLE = /[⠀-⣿]/;

describe("voice wave in a real terminal (virtual)", () => {
  let ws: string;
  let home: string;
  let app: InteractiveApp | undefined;

  beforeEach(async () => {
    ws = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-wave-ws-"));
    home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-wave-home-"));
    vi.stubEnv("RYLOW_HOME", home);
    resetVoiceLoaderForTests();
  });
  afterEach(async () => {
    app?.exit(0);
    app = undefined;
    resetVoiceLoaderForTests();
    vi.unstubAllEnvs();
    await fs.rm(ws, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
    await fs.rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  });

  async function boot(
    o: { cols?: number; rows?: number; env?: Record<string, string>; ui?: object } = {},
  ) {
    await fs.writeFile(
      path.join(home, "settings.json"),
      JSON.stringify({
        voice: { enabled: true, holdToTalk: false },
        checks: { verifyAfterEdit: false },
        ...(o.ui ? { ui: o.ui } : {}),
      }),
    );
    const fv: FakeVoice = fakeVoice(readyStatus());
    void loadVoice(async () => fv.module);
    const vt = createVirtualTerm(o.cols ?? 100, o.rows ?? 30);
    const a = new InteractiveApp({
      workspaceRoot: ws,
      modelClient: new ScriptedClient([{ text: "ok" }]),
      model: "mock/echo",
      toolRegistry: createDefaultToolRegistry(),
      trusted: true,
      mode: "ask",
      io: {
        stdin: new EventEmitter() as never,
        stdout: vt.out,
        env: { RYLOW_TEST_TTY: "1", COLORTERM: "truecolor", TERM: "xterm-256color", ...o.env },
      },
      processEvents: new EventEmitter(),
    } as never);
    app = a;
    await a.init();
    const send = (bytes: string) => {
      for (const ev of decodeInput(bytes)) a.handleInput(ev);
    };
    const look = async () => {
      await sleep(40);
      await vt.flush();
      return vt.viewport();
    };
    const type = (t: string) => {
      for (const ev of decodeInput(t)) a.handleInput(ev);
    };
    return { a, vt, fv, send, look, type };
  }

  const waveRows = (view: string[]) => view.filter((l) => BRAILLE.test(l));

  it("resize bursts mid-animation (cols 100->45->120, rows 30->10->30) leave no stale rows", async () => {
    const { a, vt, fv, send, look, type } = await boot();
    type("fix the boundary check");
    send("\x00");
    await vi.waitFor(() => expect(fv.sessions[0]?.started).toBe(true));
    await sleep(120); // mid-appear
    let view = await look();
    expect(view.join("\n")).toContain("fix the boundary check");
    expect(view.join("\n")).toContain("Listening");
    expect(waveRows(view).length).toBeGreaterThan(0);
    const wave = a.getState().voice?.wave;
    expect(wave).toBeDefined();
    const stageAt = wave?.stageAt;

    vt.resize(45, 30);
    view = await look();
    expect(view.join("\n")).toContain("fix the boundary check");
    for (const l of waveRows(view)) expect(l.length).toBeLessThanOrEqual(44);
    expect(waveRows(view).length).toBeLessThanOrEqual(1); // the 1-row wave

    vt.resize(45, 10);
    view = await look();
    expect(view.join("\n")).toContain("Listening"); // the hint row alone
    expect(view.join("\n")).toContain("fix the boundary check");
    expect(waveRows(view)).toHaveLength(0);

    vt.resize(120, 30);
    await sleep(100);
    view = await look();
    expect(waveRows(view).length).toBeGreaterThan(0);
    expect(view.join("\n")).toContain("fix the boundary check");
    // The animation never restarted: the same wave state kept its clock.
    expect(a.getState().voice?.wave?.stageAt).toBe(stageAt);
    // Exactly one hint row on the screen.
    expect(view.filter((l) => l.includes("Listening"))).toHaveLength(1);

    // Release: transcribing, then the exit; afterwards no braille is left anywhere.
    const s = fv.sessions[0];
    if (!s) throw new Error("no session");
    s.stop = async () => {
      s.stopped = true;
      await sleep(300);
      s.emit("final", "fix it", { raw: "fix it", corrections: [] });
      return "fix it";
    };
    send("\x00");
    await sleep(150);
    vt.resize(70, 20);
    view = await look();
    expect(view.join("\n")).toContain("Transcribing");
    await sleep(1000);
    view = await look();
    expect(waveRows(view)).toHaveLength(0);
    expect(vt.screen().filter((l) => BRAILLE.test(l))).toHaveLength(0);
    expect(view.join("\n")).toContain("fix the boundary check");
    expect(a.getState().voice?.wave).toBeUndefined();
  });

  it("inline screen mode: the wave is drawn in the live region below the composer, none in scrollback", async () => {
    const { a, vt, fv, send, look, type } = await boot({ ui: { screen: "inline" } });
    type("fix it");
    send("\x00");
    await vi.waitFor(() => expect(fv.sessions[0]?.started).toBe(true));
    await sleep(500);
    const view = await look();
    const box = view.findIndex((l) => l.includes("fix it"));
    const hint = view.findIndex((l) => l.includes("Listening"));
    expect(hint).toBeGreaterThan(box);
    expect(waveRows(view).length).toBeGreaterThan(0);
    for (const i of view.flatMap((l, k) => (BRAILLE.test(l) ? [k] : []))) {
      expect(i).toBeGreaterThan(box);
      expect(i).toBeLessThan(hint);
    }
    // Stop: after the exit nothing of the wave remains, not even in the scrollback.
    const s = fv.sessions[0];
    if (!s) throw new Error("no session");
    s.finalText = "done";
    send("\x00");
    await sleep(900);
    await look();
    expect(vt.screen().filter((l) => BRAILLE.test(l))).toHaveLength(0);
    expect(
      a
        .getState()
        .committedLines.map((l) => l.map((x) => x.text).join(""))
        .join(""),
    ).not.toMatch(BRAILLE);
  });

  it("a modal opening while listening removes the wave before it draws", async () => {
    const { a, fv, send, look, type } = await boot();
    type("hello");
    send("\x00");
    await vi.waitFor(() => expect(fv.sessions[0]?.started).toBe(true));
    await sleep(400);
    let view = await look();
    expect(waveRows(view).length).toBeGreaterThan(0);
    void a.openSelector("Pick one", [{ id: "a", label: "alpha" }]);
    view = await look();
    expect(view.join("\n")).toContain("Pick one");
    expect(waveRows(view)).toHaveLength(0);
    expect(a.getState().voice?.wave).toBeUndefined();
    expect(fv.sessions[0]?.stopped).toBe(true);
  });

  it("NO_COLOR: geometry only, no escape codes in the text", async () => {
    const { vt, fv, send, look, type } = await boot({ env: { NO_COLOR: "1" } });
    type("hi");
    send("\x00");
    await vi.waitFor(() => expect(fv.sessions[0]?.started).toBe(true));
    await sleep(500);
    const view = await look();
    expect(waveRows(view).length).toBeGreaterThan(0);
    expect(vt.screen().join("\n")).not.toContain("\x1b");
  });
});
