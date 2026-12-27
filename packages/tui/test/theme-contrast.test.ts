import { describe, expect, it } from "vitest";
import { approvalCardComponent } from "../src/components/approval.js";
import { composerComponent, createComposerState } from "../src/components/composer.js";
import { createSelectorState, selectorComponent } from "../src/components/selector.js";
import { statusLineComponent } from "../src/components/statusline.js";
import { toolCardComponent } from "../src/components/tool-card.js";
import type { RenderCtx } from "../src/components/types.js";
import { renderBanner } from "../src/theme/banner.js";
import { parseHex, rgbTo256 } from "../src/theme/palette.js";
import { ThemeResolver } from "../src/theme/resolver.js";
import { getTheme, listThemes } from "../src/theme/themes/index.js";
import type { TokenName } from "../src/theme/tokens.js";

function relLum(r: number, g: number, b: number): number {
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const f = parseHex(fgHex);
  const b = parseHex(bgHex);
  if (!f || !b) return 0;
  const l1 = relLum(f.r, f.g, f.b);
  const l2 = relLum(b.r, b.g, b.b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function resolveHex(val: string | undefined, palette: Record<string, string>): string | null {
  if (!val) return null;
  const raw = val.startsWith("$") ? (palette[val.slice(1)] ?? val) : val;
  return raw.startsWith("#") ? raw : null;
}

/** Converts an xterm 256-color index back to approximate #RRGGBB for contrast checks. */
function xterm256ToHex(idx: number): string {
  const hex = (n: number) => n.toString(16).padStart(2, "0");
  if (idx >= 232) {
    const v = 8 + (idx - 232) * 10;
    return `#${hex(v)}${hex(v)}${hex(v)}`;
  }
  if (idx >= 16) {
    const steps = [0, 95, 135, 175, 215, 255];
    const c = idx - 16;
    const r = steps[Math.floor(c / 36)] ?? 0;
    const g = steps[Math.floor((c % 36) / 6)] ?? 0;
    const b = steps[c % 6] ?? 0;
    return `#${hex(r)}${hex(g)}${hex(b)}`;
  }
  return "#808080";
}

const ALL_THEMES = listThemes();
const COLOR_THEMES = ALL_THEMES.filter((t) => t.name !== "rylow-mono");

describe("Theme contrast & cross-depth readability", () => {
  it("lists every built-in theme once, in picker order", () => {
    expect(ALL_THEMES.map((t) => t.name)).toEqual([
      "rylow-dark",
      "rylow-light",
      "oled",
      "tokyo-night",
      "nord",
      "solarized-dark",
      "solarized-light",
      "high-contrast",
      "rylow-mono",
      "catppuccin-mocha",
      "catppuccin-latte",
      "dracula",
      "gruvbox-dark",
      "gruvbox-light",
      "rose-pine",
      "rose-pine-dawn",
      "one-dark",
      "github-dark",
      "github-light",
      "kanagawa-wave",
      "everforest-dark",
    ]);
    expect(new Set(ALL_THEMES.map((t) => t.name)).size).toBe(ALL_THEMES.length);
    // Ported schemes say where their colors come from.
    for (const t of ALL_THEMES.slice(9)) {
      expect(t.credit?.url, t.name).toMatch(/^https:\/\/github\.com\//);
      expect(t.credit?.license, t.name).toMatch(/MIT/);
    }
  });

  it("achieves WCAG AA (>= 4.5:1) contrast for foreground text across every color theme", () => {
    for (const theme of COLOR_THEMES) {
      const name = theme.name;
      const bg = resolveHex(theme.tokens.bg?.bg, theme.palette);
      const panel = resolveHex(theme.tokens["bg.panel"]?.bg, theme.palette);
      const termBg = theme.appearance === "dark" ? "#000000" : "#FFFFFF";
      expect(bg, `${name} bg`).toBeTruthy();
      expect(panel, `${name} panel`).toBeTruthy();
      if (!bg || !panel) continue;

      const textTokens: TokenName[] = [
        "text",
        "text.muted",
        "text.subtle",
        "success",
        "warning",
        "error",
        "info",
        "role.user",
        "role.assistant",
        "role.reasoning",
        "role.system",
        "role.subagent",
        "prompt.text",
        "prompt.placeholder",
        "tool.running",
        "tool.approval",
        "tool.success",
        "tool.error",
        "tool.name",
        "tool.args",
        "border",
        "border.default",
        "status.text",
        "status.segment.model",
        "status.mode.ask",
        "status.mode.auto",
        "status.mode.yolo",
        "status.segment.cost",
        "status.segment.git",
        "syntax.comment",
        "accent",
        "link",
        "prompt.symbol",
        "md.link",
        "md.code",
        "md.heading1",
        "md.heading2",
        "md.quote",
        "syntax.keyword",
        "syntax.string",
        "syntax.number",
        "syntax.function",
        "syntax.type",
        "status.mode.plan",
        "status.mode.auto-edit",
        "status.segment.ctx.ok",
        "status.segment.ctx.warn",
        "status.segment.ctx.crit",
        "diff.hunk",
        "diff.lineNumber",
      ];

      for (const tok of textTokens) {
        const fg = resolveHex(theme.tokens[tok]?.fg, theme.palette);
        if (!fg) continue;
        expect(contrastRatio(fg, bg), `${name} ${tok} vs bg`).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(fg, panel), `${name} ${tok} vs panel`).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(fg, termBg), `${name} ${tok} vs terminal`).toBeGreaterThanOrEqual(4.5);
      }

      // Check diff and selection contrast pairs
      const addFg = resolveHex(theme.tokens["diff.add"]?.fg, theme.palette) ?? "";
      const addBg = resolveHex(theme.tokens["diff.add.bg"]?.bg, theme.palette) ?? "";
      const delFg = resolveHex(theme.tokens["diff.del"]?.fg, theme.palette) ?? "";
      const delBg = resolveHex(theme.tokens["diff.del.bg"]?.bg, theme.palette) ?? "";
      const selBg = resolveHex(theme.tokens["bg.selection"]?.bg, theme.palette) ?? "";
      const txtFg = resolveHex(theme.tokens.text?.fg, theme.palette) ?? "";
      const accFg = resolveHex(theme.tokens.accent?.fg, theme.palette) ?? "";
      const invFg = resolveHex(theme.tokens["text.inverse"]?.fg, theme.palette) ?? "";
      const invBg = resolveHex(theme.tokens["text.inverse"]?.bg, theme.palette) ?? "";

      expect(contrastRatio(addFg, addBg), `${name} diff.add`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(delFg, delBg), `${name} diff.del`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(txtFg, selBg), `${name} sel text`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(accFg, selBg), `${name} sel accent`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(invFg, invBg), `${name} inverse`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("maintains readable contrast (>= 4.0:1) after 256-color xterm quantization", () => {
    for (const theme of COLOR_THEMES) {
      const name = theme.name;
      const termBg = theme.appearance === "dark" ? "#000000" : "#FFFFFF";
      for (const tok of [
        "text",
        "text.muted",
        "text.subtle",
        "error",
        "warning",
        "success",
      ] as const) {
        const fg = resolveHex(theme.tokens[tok]?.fg, theme.palette);
        if (!fg) continue;
        const rgb = parseHex(fg);
        if (!rgb) continue;
        const qHex = xterm256ToHex(rgbTo256(rgb.r, rgb.g, rgb.b));
        expect(contrastRatio(qHex, termBg), `${name} ${tok} 256-color`).toBeGreaterThanOrEqual(4.0);
      }
    }
  });

  it("uses background-safe ANSI16 styles and clean monochrome/no-color rendering", () => {
    for (const theme of COLOR_THEMES) {
      const r4 = new ThemeResolver({ theme, colorDepth: 4 });
      if (theme.appearance === "light") {
        expect(r4.resolveStyle("warning")?.fg).not.toBe("yellow");
      }
    }

    const monoResolver = new ThemeResolver({ theme: "rylow-mono", colorDepth: 24 });
    expect(monoResolver.formatText("err", "error")).toContain("1;4m");
    expect(monoResolver.formatText("err", "error")).not.toContain("38;");

    const noColor = new ThemeResolver({ theme: "rylow-dark", colorDepth: 0 });
    expect(noColor.formatText("hello", "accent")).not.toContain("38;");
  });

  it("never leaves secondary text to the SGR dim attribute alone at 16 colors", () => {
    const secondary: TokenName[] = [
      "text.muted",
      "text.subtle",
      "status.text",
      "tool.args",
      "tool.queued",
      "prompt.placeholder",
      "role.reasoning",
      "status.mode.ask",
      "syntax.comment",
      "syntax.punctuation",
    ];
    for (const theme of COLOR_THEMES) {
      const r4 = new ThemeResolver({ theme, colorDepth: 4 });
      for (const tok of secondary) {
        const st = r4.resolveStyle(tok);
        expect(st?.fg, `${theme.name} ${tok} names a color slot`).toBeTruthy();
        expect(st?.dim, `${theme.name} ${tok} does not use dim`).toBeFalsy();
        // Dark themes use ANSI white; light themes bright black (never the dark terminals background slot).
        expect(st?.fg).toBe(theme.appearance === "light" ? "brightBlack" : "white");
      }
    }
  });

  it("every theme resolves every token at every color depth, with distinct surfaces and diff rows at 256 colors", () => {
    for (const theme of COLOR_THEMES) {
      for (const depth of [0, 4, 8, 24] as const) {
        const r = new ThemeResolver({ theme, colorDepth: depth });
        for (const tok of Object.keys(theme.tokens)) {
          expect(() => r.resolveStyle(tok), `${theme.name} ${tok} @${depth}`).not.toThrow();
        }
      }
      const r8 = new ThemeResolver({ theme, colorDepth: 8 });
      const bgOf = (tok: string): string | undefined => r8.resolveStyle(tok)?.bg;
      const idx = (tok: string): number => {
        const hex = resolveHex(bgOf(tok), theme.palette) ?? "#000000";
        const rgb = parseHex(hex);
        return rgb ? rgbTo256(rgb.r, rgb.g, rgb.b) : -1;
      };
      expect(idx("diff.add.bg"), `${theme.name} add vs del @256`).not.toBe(idx("diff.del.bg"));
      expect(idx("diff.add.bg"), `${theme.name} add vs bg @256`).not.toBe(idx("bg"));
      expect(idx("diff.del.bg"), `${theme.name} del vs bg @256`).not.toBe(idx("bg"));
      expect(idx("bg.panel"), `${theme.name} panel vs bg @256`).not.toBe(idx("bg"));
      expect(idx("bg.selection"), `${theme.name} selection vs panel @256`).not.toBe(
        idx("bg.panel"),
      );
    }
  });

  it("light themes have light backgrounds and dark text, dark themes the reverse", () => {
    for (const theme of COLOR_THEMES) {
      const bg = resolveHex(theme.tokens.bg?.bg, theme.palette) ?? "#000000";
      const text = resolveHex(theme.tokens.text?.fg, theme.palette) ?? "#000000";
      const lightBg = contrastRatio(bg, "#ffffff") < contrastRatio(bg, "#000000");
      expect(lightBg, `${theme.name} bg`).toBe(theme.appearance === "light");
      expect(contrastRatio(text, bg), `${theme.name} text`).toBeGreaterThanOrEqual(7);
    }
  });

  it("oled is pure black with borders dimmer than text and resolves at every depth", () => {
    const oled = getTheme("oled");
    expect(getTheme("black")).toBe(oled);
    expect(resolveHex(oled.tokens.bg?.bg, oled.palette)).toBe("#000000");
    const border = resolveHex(oled.tokens.border?.fg, oled.palette) ?? "";
    const text = resolveHex(oled.tokens.text?.fg, oled.palette) ?? "";
    expect(contrastRatio(border, "#000000")).toBeLessThan(contrastRatio(text, "#000000"));
    const bg256 = new ThemeResolver({ theme: oled, colorDepth: 8 }).formatLine([{ text: "x" }], {
      bg: "bg",
    });
    expect(bg256).toContain("48;5;16m");
    const bg4 = new ThemeResolver({ theme: oled, colorDepth: 4 }).formatLine([{ text: "x" }], {
      bg: "bg",
    });
    expect(bg4).toContain("40m");
    expect(new ThemeResolver({ theme: oled, colorDepth: 4 }).resolveStyle("border")?.fg).toBe(
      "brightBlack",
    );
  });

  it("renders key UI states cleanly across every theme", () => {
    for (const t of ALL_THEMES) {
      const name = t.name;
      const ctx: RenderCtx = {
        width: 100,
        height: 30,
        caps: {
          colorDepth: name === "rylow-mono" ? 0 : 24,
          unicode: "full",
          synchronizedOutput: false,
          kittyKeyboard: false,
          bracketedPaste: false,
          hyperlinks: false,
        },
        theme: new ThemeResolver({ theme: name, colorDepth: name === "rylow-mono" ? 0 : 24 }),
      };

      const banner = renderBanner({ model: "google/gemini-3.8-flash", mode: "ask" }, ctx);
      const composer = composerComponent.render(createComposerState(), ctx);
      const status = statusLineComponent.render(
        { model: "google/gemini-3.8-flash", mode: "ask", effort: "high", running: false },
        ctx,
      );
      const tool = toolCardComponent.render(
        { name: "read_file", state: "succeeded", args: { path: "a.ts" } },
        ctx,
      );
      const approval = approvalCardComponent.render(
        { tool: "shell", args: { command: "npm test" }, risk: "R2" },
        ctx,
      );
      const selector = selectorComponent.render(
        createSelectorState("Model", [{ id: "m1", label: "gemini-3.8-flash", badge: "fast" }]),
        ctx,
      );

      expect(banner.length).toBeGreaterThan(0);
      expect(composer.length).toBe(3);
      expect(status.length).toBe(1);
      expect(tool.length).toBeGreaterThan(0);
      expect(approval.length).toBeGreaterThan(0);
      expect(selector.length).toBeGreaterThan(0);
    }
  });
});
