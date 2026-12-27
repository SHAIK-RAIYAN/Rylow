import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createVirtualTerm } from "../../tui/test/helpers/virtual-term.js";
import { InteractiveApp } from "../src/interactive/app.js";
import { createDefaultToolRegistry } from "../src/interactive/tools.js";
import { readUserSettings } from "../src/runtime/settings-io.js";
import { ScriptedClient, type ScriptedTurn } from "./helpers/app-harness.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const press = (text: string) =>
  ({
    type: "key",
    key: "char",
    text,
    ctrl: false,
    alt: false,
    shift: false,
    meta: false,
    kind: "press",
  }) as never;
const key = (k: string) => ({ ...press(""), key: k, text: undefined }) as never;

let ws = "";
let home = "";
beforeEach(async () => {
  ws = await fs.mkdtemp(path.join(os.tmpdir(), "setapp-ws-"));
  home = await fs.mkdtemp(path.join(os.tmpdir(), "setapp-home-"));
  vi.stubEnv("RYLOW_HOME", home);
  vi.stubEnv("RYLOW_MODE", "");
  vi.stubEnv("RYLOW_THEME", "");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(ws, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  await fs.rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
});

async function boot(turns: ScriptedTurn[], mode = "auto", cols = 100, rows = 30) {
  const vt = createVirtualTerm(cols, rows);
  const app = new InteractiveApp({
    workspaceRoot: ws,
    modelClient: new ScriptedClient(turns),
    model: "mock/echo",
    toolRegistry: createDefaultToolRegistry(),
    trusted: true,
    mode: mode as never,
    io: {
      stdin: new EventEmitter() as never,
      stdout: vt.out,
      env: { RYLOW_TEST_TTY: "1", COLORTERM: "truecolor", TERM: "xterm-256color" },
    },
    processEvents: new EventEmitter(),
  } as never);
  await app.init();
  const screen = async () => {
    app.render();
    await sleep(30);
    await vt.flush();
    return vt.viewport().join("\n");
  };
  return { app, vt, screen };
}

const settingsCall = (id: string, changes: unknown[], reason = "You asked.") => ({
  id,
  name: "update_settings",
  args: { changes, reason },
});

describe("/settings in the app", () => {
  it("replaces the chat while open and brings it back exactly", async () => {
    const { app, screen } = await boot([{ text: "hello there" }]);
    await app.runTurn("tell me something");
    // The wordmark finishes drawing itself (300 ms) before the screen is compared.
    await sleep(400);
    const before = await screen();
    expect(before).toContain("hello there");

    app.handleInput(press("/"));
    for (const c of "settings") app.handleInput(press(c));
    app.handleInput(key("enter"));
    await sleep(60);
    const open = await screen();
    expect(open).toContain("This folder only");
    expect(open).not.toContain("hello there");
    expect(open).not.toContain("Ask anything");

    app.handleInput(key("escape"));
    await sleep(30);
    expect(await screen()).toBe(before);
    await app.dispose();
  });

  it("applies a theme at once and saves it", async () => {
    const { app, screen } = await boot([{ text: "x" }]);
    const state = app.getState();
    app.handleInput(press("/"));
    for (const c of "settings theme") app.handleInput(press(c));
    app.handleInput(key("enter"));
    await sleep(60);
    app.handleInput(key("enter"));
    app.handleInput(key("down"));
    app.handleInput(key("down"));
    await sleep(30);
    // auto, dark, oled: two steps down from auto lands on oled.
    expect(state.theme).toBe("oled");
    app.handleInput(key("enter"));
    await vi.waitFor(async () =>
      expect((await readUserSettings(home)).ui).toEqual({ theme: "oled" }),
    );
    expect(await screen()).toContain("oled");
    await app.dispose();
  });

  it("Ctrl+C closes the screen", async () => {
    const { app } = await boot([{ text: "x" }]);
    app.handleInput(press("/"));
    for (const c of "settings") app.handleInput(press(c));
    app.handleInput(key("enter"));
    await sleep(40);
    expect(app.getState().settings).toBeTruthy();
    app.handleInput({ ...press("c"), ctrl: true });
    expect(app.getState().settings).toBeNull();
    await app.dispose();
  });

  it("is available while a turn runs? no: it waits like /model", async () => {
    const { app } = await boot([{ text: "slow", delayMs: 200 }]);
    const turn = app.runTurn("go");
    await sleep(20);
    app.handleInput(press("/"));
    for (const c of "settings") app.handleInput(press(c));
    app.handleInput(key("enter"));
    await sleep(20);
    expect(app.getState().settings ?? null).toBeNull();
    await turn;
    await app.dispose();
  });
});

describe("update_settings in the app", () => {
  it("shows a Change settings card, then applies live after approval", async () => {
    const { app, screen } = await boot(
      [
        {
          toolCalls: [
            settingsCall("u1", [
              { key: "ui.theme", value: "light" },
              { key: "ui.mouse", value: false },
            ]),
          ],
        },
        { text: "Done." },
      ],
      "auto",
    );
    const state = app.getState();
    const turn = app.runTurn("use the light theme and turn off the mouse");
    await vi.waitFor(() => expect(state.approvalPrompt?.name).toBe("update_settings"));
    const card = await screen();
    expect(card).toContain("Change settings?");
    expect(card).toContain("Theme: auto → light");
    expect(card).toContain("Mouse wheel: On → Off");
    // Nothing changed or saved before the answer, and there is no "don't ask again".
    expect(state.theme).not.toBe("light");
    expect(card).not.toContain("don't ask again");
    expect(await readUserSettings(home)).toEqual({});
    app.handleInput(press("1"));
    await turn;
    expect(state.theme).toBe("light");
    expect(await readUserSettings(home)).toMatchObject({ ui: { theme: "light", mouse: false } });
    await app.dispose();
  });

  it("asks even in yolo and changes nothing when denied", async () => {
    vi.stubEnv("RYLOW_MODE", "");
    await fs.writeFile(
      path.join(home, "settings.json"),
      JSON.stringify({ permissions: { allowYolo: true } }),
    );
    const { app } = await boot(
      [
        { toolCalls: [settingsCall("u1", [{ key: "ui.theme", value: "light" }])] },
        { text: "Understood." },
      ],
      "yolo",
    );
    const state = app.getState();
    const turn = app.runTurn("light theme");
    await vi.waitFor(() => expect(state.approvalPrompt?.name).toBe("update_settings"));
    app.handleInput(key("escape"));
    await turn;
    expect(state.theme).not.toBe("light");
    expect((await readUserSettings(home)).ui).toBeUndefined();
    await app.dispose();
  });

  it("refuses a permission change without ever asking", async () => {
    const client = new ScriptedClient([
      {
        toolCalls: [
          settingsCall("u1", [{ key: "permissions.allowYolo", value: true }], "to go faster"),
        ],
      },
      { text: "I cannot do that." },
    ]);
    const vt = createVirtualTerm(100, 30);
    const app = new InteractiveApp({
      workspaceRoot: ws,
      modelClient: client,
      model: "mock/echo",
      toolRegistry: createDefaultToolRegistry(),
      trusted: true,
      mode: "auto" as never,
      io: {
        stdin: new EventEmitter() as never,
        stdout: vt.out,
        env: { RYLOW_TEST_TTY: "1", COLORTERM: "truecolor" },
      },
      processEvents: new EventEmitter(),
    } as never);
    await app.init();
    await app.runTurn("enable yolo");
    expect(app.getState().approvalPrompt).toBeNull();
    expect(app.getState().allowYolo).toBe(false);
    expect(await readUserSettings(home)).toEqual({});
    // The model is told why, in the tool result of its second request.
    const last = JSON.stringify(client.requests.at(-1)?.messages ?? []);
    expect(last).toContain("Permissions can only be changed by you");
    await app.dispose();
  });

  it("plain output keeps the tool and the old /settings summary", async () => {
    const vt = createVirtualTerm(100, 30);
    const app = new InteractiveApp({
      workspaceRoot: ws,
      modelClient: new ScriptedClient([]),
      model: "mock/echo",
      toolRegistry: createDefaultToolRegistry(),
      trusted: true,
      plain: true,
      io: { stdin: new EventEmitter() as never, stdout: vt.out, env: { RYLOW_TEST_TTY: "1" } },
      processEvents: new EventEmitter(),
    } as never);
    await app.init();
    expect(app.getState().openSettings).toBeUndefined();
    await app.dispose();
  });
});
