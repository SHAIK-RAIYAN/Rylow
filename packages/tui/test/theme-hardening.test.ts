import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { toAscii } from "../src/theme/ascii.js";
import { contrastRatio, mixHex } from "../src/theme/color-math.js";
import { loadUserThemes } from "../src/theme/custom.js";
import { formatAnsiOpen, parseHex, resolveColorRgb } from "../src/theme/palette.js";
import { ThemeResolver } from "../src/theme/resolver.js";
import { getTheme } from "../src/theme/themes/index.js";
import type { Theme } from "../src/theme/tokens.js";

describe("UX4-TUI-30: parseHex rejects non-hex digits", () => {
  it("returns null for invalid hex instead of NaN or a partial parse", () => {
    for (const bad of ["#zzz", "#zzzzzz", "#1g2233", "#12345g", "#ggg", "#12 345", "#", "#1234"]) {
      expect(parseHex(bad), bad).toBeNull();
      expect(resolveColorRgb(bad), bad).toBeNull();
    }
  });

  it("still parses valid #RGB and #RRGGBB in either case", () => {
    expect(parseHex("#fff")).toEqual({ r: 255, g: 255, b: 255 });
    expect(parseHex("#1A2b3C")).toEqual({ r: 0x1a, g: 0x2b, b: 0x3c });
    expect(parseHex("#000000 ")).toEqual({ r: 0, g: 0, b: 0 });
  });

  it("never emits NaN in an SGR for an invalid color", () => {
    for (const depth of [4, 8, 24] as const) {
      const open = formatAnsiOpen({ fg: "#zzzzzz", bg: "#1g2233" }, depth);
      expect(open).not.toContain("NaN");
      expect(open).toBe("");
    }
  });

  it("color math treats invalid hex as not a color", () => {
    expect(contrastRatio("#zzzzzz", "#000000")).toBe(0);
    expect(mixHex("#zzzzzz", "#ffffff", 0.5)).toBe("#zzzzzz");
  });

  it("a custom theme token with invalid hex is reported", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-theme-hex-"));
    try {
      fs.mkdirSync(path.join(home, "themes"));
      fs.writeFileSync(
        path.join(home, "themes", "bad.json"),
        JSON.stringify({ name: "bad", tokens: { accent: { fg: "#zzzzzz" } } }),
      );
      const load = loadUserThemes(home);
      expect(load.themes).toHaveLength(1);
      expect(load.warnings.some((w) => w.includes('"#zzzzzz" is not a color'))).toBe(true);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("UX4-TUI-31: toAscii fast path", () => {
  it("returns plain ASCII unchanged, including escapes and control characters", () => {
    const s = "\x1b[1mhello\x1b[0m\tworld\n~!@#";
    expect(toAscii(s)).toBe(s);
  });

  it("still replaces glyphs in mixed text", () => {
    expect(toAscii("a ✓ b … c")).toBe("a + b . c");
    expect(toAscii("漢字 ─")).toBe("漢字 -");
  });
});

describe("UX4-TUI-32: resolver style cache", () => {
  it("returns the same style for repeated refs and drops it when the theme changes", () => {
    const r = new ThemeResolver({ theme: "rylow-dark", colorDepth: 24 });
    const a = r.resolveStyle("accent+bg.panel");
    expect(r.resolveStyle("accent+bg.panel")).toBe(a);
    r.setTheme("dracula");
    const b = r.resolveStyle("accent+bg.panel");
    expect(b).not.toEqual(a);
    expect(b).toEqual({
      ...getTheme("dracula").tokens.accent,
      ...getTheme("dracula").tokens["bg.panel"],
    });
  });

  it("drops cached styles when the color depth changes (ansi16 overrides)", () => {
    const theme: Theme = {
      ...getTheme("rylow-dark"),
      ansi16: { accent: { fg: "magenta" } },
    };
    const r = new ThemeResolver({ theme, colorDepth: 24 });
    expect(r.resolveStyle("accent")).toBe(theme.tokens.accent);
    r.setColorDepth(4);
    expect(r.resolveStyle("accent")).toEqual({ fg: "magenta" });
    r.setColorDepth(24);
    expect(r.resolveStyle("accent")).toBe(theme.tokens.accent);
  });

  it("caches unknown refs as null and stays bounded", () => {
    const r = new ThemeResolver({ colorDepth: 24 });
    expect(r.resolveStyle("no.such.token")).toBeNull();
    expect(r.resolveStyle("no.such.token")).toBeNull();
    for (let i = 0; i < 5000; i++) r.resolveStyle(`mix:text>accent@${i}/5000`);
    const size = (r as unknown as { styleCache: Map<string, unknown> }).styleCache.size;
    expect(size).toBeLessThanOrEqual(2048);
    expect(r.resolveStyle("mix:text>accent@0/1")?.fg).toBe(r.resolveStyle("mix:text>text@0/1")?.fg);
  });
});
