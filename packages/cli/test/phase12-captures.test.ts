import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createVirtualTerm } from "../../tui/test/helpers/virtual-term.js";
import { InteractiveApp } from "../src/interactive/app.js";
import { createDefaultToolRegistry } from "../src/interactive/tools.js";
import { ScriptedClient } from "./helpers/app-harness.js";

/**
 * Phase 12 exit-gate captures. These run the real InteractiveApp on a headless
 * xterm.js terminal and check what a terminal would show. They are not a
 * substitute for looking at a real terminal (Windows Terminal, iTerm, ...),
 * which this suite cannot do.
 */

const ESC = String.fromCharCode(27);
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
  }) as const;
const enter = { ...press(""), key: "enter", text: undefined } as const;

let tmpDir: string;
let home: string;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-p12e2e-"));
  home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-p12e2e-home-"));
  vi.stubEnv("RYLOW_HOME", home);
  await fs.writeFile(
    path.join(tmpDir, "a.ts"),
    "export function check(exp: number, now: number) {\n  if (exp < now) return false;\n  return true;\n}\n",
  );
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  await fs.rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
});

interface SessionOptions {
  cols?: number;
  env?: Record<string, string>;
  ascii?: boolean;
  settings?: object;
  theme?: string;
}

async function startSession(opts: SessionOptions = {}) {
  const cols = opts.cols ?? 80;
  const vt = createVirtualTerm(cols, 60);
  let raw = "";
  const write = vt.out.write.bind(vt.out);
  vt.out.write = ((s: string) => {
    raw += s;
    return write(s);
  }) as typeof vt.out.write;
  // No verification run after the edit (it would ask for approval and wait).
  const settings = { checks: { verifyAfterEdit: false }, ...(opts.settings ?? {}) };
  await fs.writeFile(path.join(home, "settings.json"), JSON.stringify(settings));
  const client = new ScriptedClient([
    { toolCalls: [{ id: "r1", name: "read_file", args: { path: "a.ts" } }] },
    {
      toolCalls: [
        {
          id: "e1",
          name: "edit_file",
          args: { path: "a.ts", edits: [{ old: "exp < now", new: "exp <= now" }] },
        },
      ],
    },
    {
      text: "I fixed the boundary check:\n\n```ts\nif (exp <= now) return false;\n```\n\nThe **comparison** is now inclusive.",
    },
  ]);
  const app = new InteractiveApp({
    workspaceRoot: tmpDir,
    modelClient: client,
    model: "mock/echo",
    toolRegistry: createDefaultToolRegistry(),
    trusted: true,
    mode: "auto-edit",
    ascii: opts.ascii,
    theme: opts.theme,
    io: {
      stdin: new (await import("node:events")).EventEmitter() as unknown as NodeJS.ReadableStream,
      stdout: vt.out,
      env: { RYLOW_TEST_TTY: "1", COLORTERM: "truecolor", TERM: "xterm-256color", ...opts.env },
    },
    processEvents: new (await import("node:events")).EventEmitter(),
  });
  await app.init();
  return { app, vt, raw: () => raw, clearRaw: () => (raw = "") };
}

async function type(app: InteractiveApp, text: string): Promise<void> {
  for (const c of text) app.handleInput(press(c));
  app.handleInput(enter);
}

const wrappedRows = (vt: ReturnType<typeof createVirtualTerm>): number[] => {
  const b = vt.term.buffer.active;
  const out: number[] = [];
  for (let i = 0; i < b.length; i++) if (b.getLine(i)?.isWrapped) out.push(i);
  return out;
};

describe("exit gate 1: a full turn with tools, a diff and a code block", () => {
  it("shows the conversation, tool cards with a real diff, markdown and the status line", async () => {
    const { app, vt } = await startSession();
    await app.runTurn("fix the failing boundary check");
    app.render();
    await vt.flush();
    const screen = vt.content();
    const text = screen.join("\n");

    expect(text).toContain("Welcome to Rylow");
    expect(text).toContain("> fix the failing boundary check");
    expect(text).toMatch(/● Read a\.ts/);
    expect(text).toContain("⎿ 5 lines");
    expect(text).toMatch(/● Edit a\.ts/);
    expect(text).toContain("⎿ +1 −1");
    expect(text).toContain("-   if (exp < now) return false;");
    expect(text).toContain("+   if (exp <= now) return false;");
    expect(text.split("\n").some((r) => /^ +ts +$/.test(r))).toBe(true);
    expect(text).toContain(" if (exp <= now) return false;");
    expect(text).toContain("The comparison is now inclusive.");
    expect(text).not.toContain("**");
    // Status line and composer stay at the bottom.
    expect(screen.some((r) => r.includes("echo") && r.includes("auto-edit"))).toBe(true);
    expect(screen.some((r) => r.startsWith("╭") && r.includes("─"))).toBe(true);
    expect(await fs.readFile(path.join(tmpDir, "a.ts"), "utf8")).toContain("exp <= now");
    await app.dispose();
  });
});

describe("exit gate 2-4: themes, custom theme, ui.colors", () => {
  const sgr = (r: number, g: number, b: number) => `38;2;${r};${g};${b}`;

  it("/theme switches between three themes and the composer prompt color follows", async () => {
    const { app, vt, raw, clearRaw } = await startSession({ theme: "rylow-dark" });
    app.render();
    expect(raw()).toContain(sgr(0x9d, 0x7c, 0xff)); // rylow-dark accent (violet)
    for (const [name, rgb] of [
      ["nord", sgr(0x88, 0xc0, 0xd0)],
      ["tokyo-night", sgr(0xbb, 0x9a, 0xf7)],
      ["solarized-dark", sgr(0x4b, 0xca, 0xbf)],
    ] as const) {
      clearRaw();
      await type(app, `/theme ${name}`);
      await vi.waitFor(() => expect(raw()).toContain(rgb));
      expect(app.getState().theme).toBe(name);
    }
    // The choice was saved for the next launch.
    await vi.waitFor(
      async () => {
        const saved = JSON.parse(await fs.readFile(path.join(home, "settings.json"), "utf8"));
        expect(saved.ui?.theme).toBe("solarized-dark");
      },
      { timeout: 8000, interval: 100 },
    );
    await vt.flush();
    await app.dispose();
  });

  it("a custom ~/.rylow/themes/my.json is picked up by name and by /theme", async () => {
    await fs.mkdir(path.join(home, "themes"));
    await fs.writeFile(
      path.join(home, "themes", "my.json"),
      JSON.stringify({
        name: "my",
        extends: "nord",
        tokens: { "prompt.symbol": { fg: "#ff00aa", bold: true } },
      }),
    );
    await fs.writeFile(path.join(home, "themes", "broken.json"), "{ nope");
    const { app, raw } = await startSession({ theme: "my" });
    app.render();
    expect(raw()).toContain(sgr(255, 0, 170));
    // The broken file became a startup warning, not a crash.
    expect(
      app
        .getState()
        .committedLines.map((l) => l.map((s) => s.text).join(""))
        .join("\n"),
    ).toContain("broken.json skipped");
    expect(app.getState().customThemeNames).toEqual(["my"]);
    await app.dispose();
  });

  it("ui.colors.accent recolors the prompt symbol", async () => {
    const { app, raw } = await startSession({
      settings: { ui: { colors: { accent: "#12ab34" } } },
    });
    app.render();
    expect(raw()).toContain(sgr(0x12, 0xab, 0x34));
    await app.dispose();
  });
});

describe("exit gate 5: NO_COLOR (mono)", () => {
  it("emits no color escape sequences but keeps every word", async () => {
    const { app, vt, raw } = await startSession({ env: { NO_COLOR: "1" } });
    await app.runTurn("fix it");
    app.render();
    await vt.flush();
    expect(raw()).not.toMatch(
      new RegExp(`${ESC}\\[[0-9;]*(?:3[0-7]|4[0-7]|9[0-7]|10[0-7]|38|48)(?:;[0-9;]*)?m`),
    );
    expect(raw()).not.toContain("38;");
    expect(raw()).not.toContain("48;");
    const text = vt.content().join("\n");
    expect(text).toContain("● Edit a.ts");
    expect(text).toContain("+   if (exp <= now) return false;");
    await app.dispose();
  });
});

describe("exit gate 6: --ascii", () => {
  it("draws only printable ASCII, including the cards, diff, code block and composer", async () => {
    const { app, vt } = await startSession({ ascii: true });
    await app.runTurn("fix it");
    app.render();
    await vt.flush();
    const screen = vt.content();
    for (const row of screen) expect(row, row).toMatch(/^[\x20-\x7e]*$/);
    const text = screen.join("\n");
    expect(text).toContain("> fix it");
    expect(text).toContain("* Read a.ts");
    expect(text).toContain("* Edit a.ts");
    expect(screen.some((r) => r.startsWith("+-") && r.endsWith("-+"))).toBe(true);
    await app.dispose();
  });
});

describe("exit gate 7: an 80-column window, nothing wrapped", () => {
  it("no row of the whole buffer is a wrapped continuation and none is wider than 79 columns", async () => {
    const { app, vt } = await startSession({ cols: 80 });
    app.render();
    await app.runTurn(
      "please fix the boundary check in a.ts, it is wrong when the two values are equal",
    );
    app.render();
    await vt.flush();
    expect(wrappedRows(vt)).toEqual([]);
    for (const row of vt.screen()) expect(row.length, row).toBeLessThanOrEqual(79);
    await app.dispose();
  });

  it("holds at 60 columns too", async () => {
    const { app, vt } = await startSession({ cols: 60 });
    await app.runTurn("fix the boundary check");
    app.render();
    await vt.flush();
    expect(wrappedRows(vt)).toEqual([]);
    for (const row of vt.screen()) expect(row.length, row).toBeLessThanOrEqual(59);
    await app.dispose();
  });
});
