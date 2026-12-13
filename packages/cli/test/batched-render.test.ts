import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { InputEvent } from "@rylow/tui";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InteractiveApp } from "../src/interactive/app.js";
import { createMockIo, ScriptedClient } from "./helpers/app-harness.js";

const char = (text: string): InputEvent => ({
  type: "key",
  key: "char",
  ctrl: false,
  alt: false,
  shift: false,
  meta: false,
  text,
  kind: "press",
});

describe("batched rendering (P05-T14)", () => {
  let tmpDir: string;
  let app: InteractiveApp | undefined;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-batch-"));
  });

  afterEach(async () => {
    app?.exit(0);
    app = undefined;
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("a burst of keypresses produces one render on the next tick", async () => {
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
    let renders = 0;
    const original = app.render.bind(app);
    app.render = () => {
      renders++;
      original();
    };
    for (const ch of "hello world") app.handleInput(char(ch));
    expect(renders).toBe(0);
    expect(app.getState().composer.buffer).toBe("hello world");
    await new Promise((r) => setImmediate(r));
    expect(renders).toBe(1);
  });
});
