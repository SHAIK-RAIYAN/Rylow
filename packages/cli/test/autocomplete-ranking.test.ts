import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { getFilteredSuggestions, type InputEvent, isKnownCommand } from "@rylow/tui";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InteractiveApp } from "../src/interactive/app.js";
import { createMockIo, ScriptedClient } from "./helpers/app-harness.js";

const key = (name: "enter" | "tab", text?: string): InputEvent => ({
  type: "key",
  key: name,
  ctrl: false,
  alt: false,
  shift: false,
  meta: false,
  text,
  kind: "press",
});
const char = (text: string): InputEvent => ({ ...key("enter"), key: "char", text });

describe("autocomplete ranking (P05-T11)", () => {
  it("ranks exact, then prefix, then substring matches on the command name", () => {
    expect(getFilteredSuggestions("/mode")[0]?.command).toBe("/mode");
    expect(getFilteredSuggestions("/mo").map((i) => i.command)).toEqual([
      "/model",
      "/mode",
      "/memory",
    ]);
    // "/re" matches names only: no /effort through its "reasoning" description.
    const re = getFilteredSuggestions("/re").map((i) => i.command);
    expect(re).not.toContain("/effort");
    expect(re.slice(0, 2)).toEqual(["/review", "/recall"]);
  });

  it("recognises complete commands with or without arguments", () => {
    expect(isKnownCommand("/mode")).toBe(true);
    expect(isKnownCommand("  /mode auto ")).toBe(true);
    expect(isKnownCommand("/mod")).toBe(false);
  });
});

describe("Enter runs the command as typed (P05-T11)", () => {
  let tmpDir: string;
  let app: InteractiveApp | undefined;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-ac-"));
  });

  afterEach(async () => {
    app?.exit(0);
    app = undefined;
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  async function typed(text: string) {
    const { io } = createMockIo();
    app = new InteractiveApp({
      workspaceRoot: tmpDir,
      modelClient: new ScriptedClient([]),
      model: "mock/echo",
      trusted: true,
      io,
      plain: true,
    });
    await app.init();
    const submitted: string[] = [];
    (app as unknown as { submit: (t: string) => void }).submit = (t: string) => {
      submitted.push(t);
    };
    for (const ch of text) app.handleInput(char(ch));
    return { a: app, submitted };
  }

  it("/mode + Enter submits /mode, not the first suggestion /model", async () => {
    const { a, submitted } = await typed("/mode");
    expect(a.getState().autocomplete?.items[0]?.command).toBe("/mode");
    const ac = a.getState().autocomplete;
    if (ac) ac.selectedIndex = 1; // even with another item highlighted
    a.handleInput(key("enter"));
    expect(submitted).toEqual(["/mode"]);
  });

  it("Tab completes to the highlighted suggestion", async () => {
    const { a, submitted } = await typed("/mo");
    a.handleInput(key("tab"));
    expect(a.getState().composer.buffer).toBe("/model ");
    expect(submitted).toEqual([]);
  });

  it("Enter on a partial command still runs the highlighted suggestion", async () => {
    const { a, submitted } = await typed("/cos");
    a.handleInput(key("enter"));
    expect(submitted).toEqual(["/cost"]);
  });
});
