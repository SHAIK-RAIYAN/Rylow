import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelClient, NormalizedRequest } from "@rylow/ai";
import { settingsSchema } from "@rylow/protocol";
import { PiTuiRenderer } from "@rylow/tui";
import { describe, expect, it } from "vitest";
import { runCli } from "../src/cli.js";
import { resolveSessionIdPrefix, shortSessionId } from "../src/commands/resume.js";
import { classifyInteractiveError } from "../src/interactive/errors.js";
import { createShellOnceClient } from "../src/interactive/shell-turn.js";

async function toolCallIds(client: ModelClient): Promise<string[]> {
  const ids: string[] = [];
  const req = { model: { id: "m" } } as unknown as NormalizedRequest;
  for await (const ev of client.stream(req)) {
    if (ev.type === "end") {
      for (const part of ev.message.content) if (part.type === "tool_call") ids.push(part.id);
    }
  }
  return ids;
}

describe("!cmd tool-call ids are unique (review 2)", () => {
  it("two shell turns never share an id", async () => {
    const a = await toolCallIds(createShellOnceClient("echo 1"));
    const b = await toolCallIds(createShellOnceClient("echo 2"));
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(1);
    expect(a[0]).not.toBe(b[0]);
  });
});

describe("real renderer reports its scroll limit (review 1)", () => {
  function fakeOut(rows: number) {
    return {
      write: () => true,
      columns: 80,
      rows,
      isTTY: true,
      on: () => undefined,
      off: () => undefined,
      removeListener: () => undefined,
    } as unknown as NodeJS.WritableStream;
  }
  const caps = {
    isTTY: true,
    synchronizedOutput: false,
    kittyKeyboard: false,
    bracketedPaste: false,
    hyperlinks: false,
    colorDepth: 0,
    unicode: "full",
  } as never;

  it("getMaxScroll is committed rows minus the chat area, not rows minus one", async () => {
    const r = new PiTuiRenderer(caps, { stdout: fakeOut(24), cols: 80, rows: 24 });
    await r.start({ mode: "fullscreen" });
    const committed = Array.from({ length: 100 }, (_, i) => [{ text: `row ${i}` }]);
    r.render({ committed, live: [[{ text: "composer" }]] });
    const max = r.getMaxScroll();
    expect(max).toBe(100 - 23); // 24 rows, 1 live row
    await r.stop();
  });
});

describe("ui.mouse is honoured (review 3)", () => {
  async function startOutput(mouse: boolean | undefined): Promise<string> {
    let raw = "";
    const out = {
      write: (s: string) => {
        raw += s;
        return true;
      },
      columns: 80,
      rows: 24,
      isTTY: true,
      on: () => undefined,
      off: () => undefined,
      removeListener: () => undefined,
    } as unknown as NodeJS.WritableStream;
    const r = new PiTuiRenderer(
      {
        isTTY: true,
        synchronizedOutput: false,
        kittyKeyboard: false,
        bracketedPaste: false,
        hyperlinks: false,
        colorDepth: 0,
        unicode: "full",
      } as never,
      { stdout: out, cols: 80, rows: 24, mouse },
    );
    await r.start({ mode: "fullscreen" });
    await r.stop();
    return raw;
  }

  it("captures the mouse by default and not when mouse is false", async () => {
    expect(await startOutput(undefined)).toContain("\x1b[?1000h");
    expect(await startOutput(true)).toContain("\x1b[?1006h");
    const off = await startOutput(false);
    expect(off).not.toContain("\x1b[?1000h");
    expect(off).not.toContain("\x1b[?1006h");
  });

  it("the setting exists, defaults to true, and survives parsing", () => {
    expect(settingsSchema.parse({}).ui.mouse).toBe(true);
    expect(settingsSchema.parse({ ui: { mouse: false } }).ui.mouse).toBe(false);
  });
});

describe("advice only names things that exist (review 4, 7)", () => {
  it("the generic error does not send people to /debug", () => {
    const e = classifyInteractiveError(new Error("boom"));
    const all = JSON.stringify(e);
    expect(all).not.toContain("run /debug");
    expect(all).toContain("RYLOW_DEBUG=1");
  });
});

describe("short session id (review 5)", () => {
  it("short ids resolve to the one session they start; exact and ambiguous cases", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-sid-"));
    try {
      const a = "ses_01ABCDEFGHJKMNPQ1";
      const b = "ses_01ABCDEFGHJKMNPQ2";
      const c = "ses_01ZZZZZZZZZZZZZZ9";
      for (const n of [a, b, c]) await fs.mkdir(path.join(dir, n));
      expect(shortSessionId(c)).toBe(c.slice(0, 16));
      expect(await resolveSessionIdPrefix(dir, shortSessionId(c))).toEqual({
        kind: "match",
        id: c,
      });
      expect(await resolveSessionIdPrefix(dir, a)).toEqual({ kind: "exact" });
      const amb = await resolveSessionIdPrefix(dir, "ses_01ABCDEF");
      expect(amb.kind).toBe("ambiguous");
      expect((await resolveSessionIdPrefix(dir, "ses_nope")).kind).toBe("none");
      expect((await resolveSessionIdPrefix(path.join(dir, "missing"), "x")).kind).toBe("none");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe("typo guard only fires for a lone word (review 6)", () => {
  it("a sentence that starts with a command-like word is not a typo", async () => {
    for (const args of [
      ["mode", "switching", "is", "broken"],
      ["runs", "the", "tests"],
      ["modle", "x"],
    ]) {
      let err = "";
      const io = {
        stdout: { write: () => true },
        stderr: {
          write: (s: string) => {
            err += s;
            return true;
          },
        },
        env: {},
      };
      await runCli(args, io as never);
      expect(err).not.toContain("Did you mean");
    }
  });
});
