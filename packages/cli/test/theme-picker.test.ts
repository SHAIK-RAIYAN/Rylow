import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { InputEvent } from "@rylow/tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InteractiveApp } from "../src/interactive/app.js";
import { executeSlashCommand } from "../src/interactive/commands.js";

function createMockIo() {
  const io = {
    stdin: new EventEmitter() as unknown as NodeJS.ReadableStream,
    stdout: { write: () => true, columns: 80, rows: 24 },
    env: { RYLOW_TEST_TTY: "1", NO_COLOR: "1" },
  };
  return { io };
}

const key = (name: string): InputEvent => ({
  type: "key",
  key: name as never,
  ctrl: false,
  alt: false,
  shift: false,
  meta: false,
  kind: "press",
});

describe("/theme picker", () => {
  let tmpDir: string;
  let home: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-theme-pick-"));
    home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-theme-home-"));
    vi.stubEnv("RYLOW_HOME", home);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
    await fs.rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  });

  it("groups themes Dark and Light with a swatch each, previews while moving and reverts on Esc", async () => {
    const { io } = createMockIo();
    const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: false });
    await app.init();
    const state = app.getState();
    await executeSlashCommand("/theme dracula", state);
    expect(state.theme).toBe("dracula");

    const seen: string[] = [];
    const setTheme = state.setTheme;
    state.setTheme = (name: string) => {
      seen.push(name);
      return setTheme?.(name) ?? false;
    };

    const done = executeSlashCommand("/theme", state);
    const sel = state.selector;
    expect(sel?.title).toBe("Select Terminal Theme");
    const items = sel?.items as {
      id: string;
      group?: string;
      swatch?: { bg?: string; colors: string[] };
    }[];
    // Order: auto, dark ones, light ones, accessible ones.
    const groups = items.map((i) => i.group);
    const firstOf = (g: string) => groups.indexOf(g);
    expect(groups[0]).toBe("Auto");
    expect(firstOf("Dark")).toBeLessThan(firstOf("Light"));
    expect(firstOf("Light")).toBeLessThan(firstOf("Accessible"));
    expect(items.filter((i) => i.group === "Light").map((i) => i.id)).toEqual([
      "light",
      "solarized-light",
      "catppuccin-latte",
      "gruvbox-light",
      "rose-pine-dawn",
      "github-light",
    ]);
    expect(items.filter((i) => i.group === "Accessible").map((i) => i.id)).toEqual([
      "high-contrast",
      "mono",
    ]);
    const mocha = items.find((i) => i.id === "catppuccin-mocha");
    expect(mocha?.swatch?.bg).toBe("#1e1e2e");
    expect(mocha?.swatch?.colors).toHaveLength(6);
    // The highlight starts on the active theme.
    expect(items[sel?.selectedIndex ?? 0]?.id).toBe("dracula");

    // Moving previews the highlighted theme at once.
    app.handleInput(key("down"));
    expect(seen.at(-1)).toBe(items[sel?.selectedIndex ?? 0]?.id);
    expect(state.theme).toBe(items[sel?.selectedIndex ?? 0]?.id);
    expect(state.theme).not.toBe("dracula");

    // Esc puts the theme back.
    app.handleInput(key("escape"));
    const res = await done;
    expect(res.handled).toBe(true);
    expect(state.theme).toBe("dracula");
    await app.dispose();
  });

  it("accepts every built-in name and the common short names", async () => {
    const { io } = createMockIo();
    const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: false });
    await app.init();
    for (const name of ["catppuccin", "mocha", "gruvbox", "rosepine", "kanagawa", "github-dark"]) {
      const res = await executeSlashCommand(`/theme ${name}`, app.getState());
      expect(res.message, name).toContain("Active theme switched");
    }
    const bad = await executeSlashCommand("/theme nonsense", app.getState());
    expect(bad.message).toContain("Unknown theme");
    await app.dispose();
  });
});
