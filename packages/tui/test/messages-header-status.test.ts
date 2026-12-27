import { describe, expect, it } from "vitest";
import { renderHeader, shortenHome } from "../src/components/header.js";
import { assistantMessageComponent, userMessageComponent } from "../src/components/message.js";
import {
  contextStyle,
  type StatusLineProps,
  shortModelName,
  statusLineComponent,
} from "../src/components/statusline.js";
import type { RenderCtx } from "../src/components/types.js";
import { linesToString, lineWidth } from "../src/components/utils.js";
import { BANNER_NARROW_COLUMNS, renderBanner } from "../src/theme/banner.js";
import { ThemeResolver } from "../src/theme/resolver.js";
import { getTheme } from "../src/theme/themes/index.js";

function ctx(width: number, unicode: "full" | "ascii" = "full"): RenderCtx {
  return {
    width,
    theme: getTheme("rylow-dark"),
    caps: {
      colorDepth: 24,
      unicode,
      kittyKeyboard: false,
      synchronizedOutput: false,
      bracketedPaste: false,
      hyperlinks: false,
    },
  };
}

describe("user and assistant messages (P12-T06)", () => {
  it("a user message is a dim '> ' and the text, continuation lines indented 2 and word-wrapped", () => {
    const text =
      "this is a long request that needs to wrap around at the narrow width of the terminal";
    const lines = userMessageComponent.render({ content: text }, ctx(30));
    const rows = linesToString(lines).split("\n");
    expect(rows[0]?.startsWith("> ")).toBe(true);
    for (const r of rows.slice(1)) expect(r.startsWith("  ")).toBe(true);
    for (const l of lines) expect(lineWidth(l)).toBeLessThanOrEqual(29);
    expect(rows.map((r) => r.slice(2)).join(" ")).toBe(text);
    expect(lines[0]?.[0]).toEqual({ text: "> ", style: "text.subtle" });
  });

  it("keeps the user's own line breaks and blank lines", () => {
    const rows = linesToString(userMessageComponent.render({ content: "a\n\nb" }, ctx(40))).split(
      "\n",
    );
    expect(rows).toEqual(["> a", "  ", "  b"]);
  });

  it("an assistant message is a '●' bullet and the text, with no header and no streaming tag", () => {
    const out = linesToString(
      assistantMessageComponent.render({ content: "Hello **there**" }, ctx(60)),
    );
    expect(out).toBe("● Hello there");
    const streaming = linesToString(
      assistantMessageComponent.render({ content: "Hello", streaming: true }, ctx(60)),
    );
    expect(streaming).toBe("● Hello");
    // The rest of an answer committed in pieces has no second bullet.
    const more = linesToString(
      assistantMessageComponent.render({ content: "Hello", continuation: true }, ctx(60)),
    );
    expect(more).toBe("  Hello");
  });

  it("assistant text wraps inside the indent and fits the width", () => {
    const long = "word ".repeat(40);
    for (const l of assistantMessageComponent.render({ content: long }, ctx(40))) {
      expect(lineWidth(l)).toBeLessThanOrEqual(39);
    }
  });
});

describe("session header (P12-T06)", () => {
  it("is '● rylow  v{version}  ·  {cwd}  ·  {branch}'", () => {
    const row = linesToString([
      renderHeader({ version: "0.2.0", cwd: "~/code/myapp", branch: "main" }, { width: 80 }),
    ]);
    expect(row).toBe(" ● rylow  v0.2.0  ·  ~/code/myapp  ·  main");
  });

  it("omits the branch outside a repo and cuts a long path in the middle", () => {
    expect(linesToString([renderHeader({ version: "1.0.0", cwd: "~/x" }, { width: 80 })])).toBe(
      " ● rylow  v1.0.0  ·  ~/x",
    );
    const long = renderHeader(
      {
        version: "1.0.0",
        cwd: "~/a/very/long/path/that/goes/on/and/on/to/project",
        branch: "feature/login",
      },
      { width: 50 },
    );
    expect(lineWidth(long)).toBeLessThanOrEqual(49);
    expect(linesToString([long])).toContain("feature/login");
    expect(linesToString([long])).toContain("…");
  });

  it("shortens the home directory to ~ on both separators", () => {
    expect(shortenHome("/home/me/code/app", "/home/me")).toBe("~/code/app");
    expect(shortenHome("C:\\Users\\me\\code", "C:\\Users\\me")).toBe("~\\code");
    expect(shortenHome("/home/me", "/home/me/")).toBe("~");
    expect(shortenHome("/home/meow/x", "/home/me")).toBe("/home/meow/x");
    expect(shortenHome("/etc", undefined)).toBe("/etc");
    // Windows: drive letter case and slash kind do not matter.
    expect(shortenHome("c:/users/me/code", "C:\\Users\\me")).toBe("~/code");
    expect(shortenHome("C:\\USERS\\ME\\code", "c:\\users\\me\\")).toBe("~\\code");
    expect(shortenHome("C:\\Users\\meow\\x", "C:\\Users\\me")).toBe("C:\\Users\\meow\\x");
    expect(shortenHome("D:\\Users\\me", "C:\\Users\\me")).toBe("D:\\Users\\me");
  });
});

describe("banner (P12-T06)", () => {
  it("uses a narrow layout of at most 60 columns below 100 columns", () => {
    for (const width of [40, 60, 80, 99]) {
      const lines = renderBanner(
        { model: "anthropic/claude-sonnet-5-5", mode: "ask", version: "0.2.0" },
        ctx(width),
      );
      for (const l of lines) {
        expect(lineWidth(l), `width ${width}`).toBeLessThanOrEqual(
          Math.min(BANNER_NARROW_COLUMNS, width - 1),
        );
      }
      expect(linesToString(lines)).toContain("Terminal AI Coding Agent");
      expect(linesToString(lines)).toContain("/help");
    }
  });

  it("the wide layout never runs past the edge either", () => {
    for (const width of [100, 120]) {
      for (const l of renderBanner({ model: "openai/gpt-4o", mode: "ask" }, ctx(width))) {
        expect(lineWidth(l)).toBeLessThanOrEqual(width - 1);
      }
    }
  });
});

describe("status line (P12-T06)", () => {
  const props: StatusLineProps = {
    model: "anthropic/claude-sonnet-5-5",
    effort: "high",
    mode: "ask",
    contextPercent: 23,
    costUsd: 0.042,
    gitBranch: "main",
    subagents: 2,
    running: true,
  };

  for (const width of [60, 80, 120]) {
    it(`golden: status line at width ${width}`, async () => {
      const lines = statusLineComponent.render(props, ctx(width));
      expect(lines).toHaveLength(1);
      expect(lineWidth(lines[0] ?? [])).toBe(width - 1);
      await expect(`${linesToString(lines)}\n`).toMatchFileSnapshot(
        `golden/statusline-${width}.txt`,
      );
    });
  }

  it("keeps context percent at 40 columns by shortening the model first", () => {
    const row = linesToString(
      statusLineComponent.render({ ...props, mode: "auto-edit", costUsd: 0.5 }, ctx(40)),
    );
    expect(row).toContain("auto-edit");
    expect(row).toContain("% ctx");
  });

  it("shows the hint on the left and model · mode · ctx · cost on the right", () => {
    // While a turn runs the working row owns "esc to interrupt": the left hint is empty.
    const row = linesToString(statusLineComponent.render(props, ctx(100)));
    expect(row).not.toContain("interrupt");
    expect(row.startsWith(" main")).toBe(false);
    expect(row.trimEnd().endsWith("claude-sonnet-5-5 · high · ask · 23% ctx · $0.04")).toBe(true);
    const idle = linesToString(statusLineComponent.render({ ...props, running: false }, ctx(100)));
    expect(idle.startsWith(" ? for shortcuts")).toBe(true);
    const custom = linesToString(
      statusLineComponent.render({ ...props, hint: "Enter to queue" }, ctx(100)),
    );
    expect(custom.startsWith(" Enter to queue")).toBe(true);
  });

  it("drops the hint, branch and agents first when there is no room, never the mode", () => {
    const row = linesToString(statusLineComponent.render(props, ctx(50)));
    expect(row).not.toContain("interrupt");
    expect(row).toContain("ask");
    for (const width of [20, 25, 30, 40, 50, 60]) {
      const r = linesToString(statusLineComponent.render({ ...props, mode: "yolo" }, ctx(width)));
      expect(r, `width ${width}`).toContain("yolo");
    }
  });

  it("colors the mode chip and the context percentage", () => {
    const chip = (mode: string) =>
      statusLineComponent
        .render({ ...props, mode }, ctx(100))[0]
        ?.find((s) => s.text === mode)
        ?.style?.split("+")[0];
    expect(chip("plan")).toBe("status.mode.plan");
    expect(chip("auto-edit")).toBe("status.mode.auto-edit");
    expect(chip("auto")).toBe("status.mode.auto");
    expect(chip("yolo")).toBe("status.mode.yolo");
    expect(contextStyle(69)).toBe("status.segment.ctx.ok");
    expect(contextStyle(70)).toBe("status.segment.ctx.warn");
    expect(contextStyle(89)).toBe("status.segment.ctx.warn");
    expect(contextStyle(90)).toBe("status.segment.ctx.crit");
    // Different themes give the modes different colors: plan blue, yolo red.
    const r = new ThemeResolver({ theme: "rylow-dark", colorDepth: 24 });
    expect(r.resolveStyle("status.mode.plan")?.fg).not.toBe(r.resolveStyle("status.mode.yolo")?.fg);
  });

  it("paints the whole row on status.bg", () => {
    const line = statusLineComponent.render(props, ctx(80))[0] ?? [];
    expect(line.every((s) => s.style?.includes("status.bg"))).toBe(true);
    const r = new ThemeResolver({ theme: "rylow-dark", colorDepth: 24 });
    expect(r.formatLine(line)).toContain(";48;2;");
    const mono = new ThemeResolver({ theme: "rylow-dark", colorDepth: 0 });
    expect(mono.formatLine(line)).not.toContain("48;");
  });

  it("strips the provider prefix and never prints a misleading $0.00", () => {
    expect(shortModelName("openrouter/anthropic/claude-x")).toBe("anthropic/claude-x");
    expect(shortModelName("gpt-5")).toBe("gpt-5");
    expect(
      linesToString(statusLineComponent.render({ ...props, costUsd: 0 }, ctx(100))),
    ).not.toContain("$");
  });

  it("uses ASCII separators in ASCII mode", () => {
    const row = linesToString(statusLineComponent.render(props, ctx(100, "ascii")));
    expect(row).toContain("claude-sonnet-5-5 | high | ask");
  });
});

describe("status line without a model", () => {
  it("says 'no model' instead of leaving a stray separator before the mode", () => {
    for (const width of [40, 80]) {
      const row = linesToString(statusLineComponent.render({ model: "", mode: "ask" }, ctx(width)));
      expect(row).toContain("no model · ask");
      expect(row).not.toMatch(/ {2}· ask/);
    }
  });
});
