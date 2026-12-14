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
import { listThemes } from "../src/theme/themes/index.js";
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
  it("preserves all 8 expected built-in themes", () => {
    expect(ALL_THEMES.map((t) => t.name)).toEqual([
      "rylow-dark",
      "rylow-light",
      "tokyo-night",
      "nord",
      "solarized-dark",
      "solarized-light",
      "high-contrast",
      "rylow-mono",
    ]);
  });

  it("achieves WCAG AA (>= 4.5:1) contrast for foreground text across all 7 color themes", () => {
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
      expect(r4.resolveStyle("text.muted")).not.toEqual({ fg: "brightBlack" });
      expect(r4.resolveStyle("text.subtle")).not.toEqual({ fg: "brightBlack" });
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

  it("renders key UI states cleanly across all 8 themes", () => {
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
