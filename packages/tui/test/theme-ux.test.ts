import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { stringWidth } from "../src/components/utils.js";
import { toAscii } from "../src/theme/ascii.js";
import {
  renderBanner,
  renderLogo,
  renderWelcomeBox,
  WELCOME_BOX_MAX_COLUMNS,
} from "../src/theme/banner.js";
import { buildTheme, loadUserThemes, themeNeedsBackground } from "../src/theme/custom.js";
import { formatAnsiClose, formatAnsiOpen, parseHex, rgbTo256 } from "../src/theme/palette.js";
import { ThemeResolver } from "../src/theme/resolver.js";
import { getTheme, listThemes } from "../src/theme/themes/index.js";
import { TOKEN_NAMES, type TokenName } from "../src/theme/tokens.js";

const ESC = String.fromCharCode(27);

function xtermHex(idx: number): string {
  const hex = (n: number) => n.toString(16).padStart(2, "0");
  if (idx >= 232) {
    const v = 8 + (idx - 232) * 10;
    return `#${hex(v)}${hex(v)}${hex(v)}`;
  }
  const steps = [0, 95, 135, 175, 215, 255];
  const c = idx - 16;
  return `#${hex(steps[Math.floor(c / 36)] ?? 0)}${hex(steps[Math.floor((c % 36) / 6)] ?? 0)}${hex(steps[c % 6] ?? 0)}`;
}

function q(hexColor: string): number {
  const rgb = parseHex(hexColor);
  if (!rgb) throw new Error(hexColor);
  return rgbTo256(rgb.r, rgb.g, rgb.b);
}

function text(lines: { text: string }[][]): string[] {
  return lines.map((l) => l.map((s) => s.text).join(""));
}

describe("rgbTo256 (GAP-TUI-INPUT-MODAL-AND-THEMES-01/02)", () => {
  it("keeps bluish dark grays gray instead of a saturated cube hue", () => {
    // Nord bg was teal (23), Tokyo panel navy (17).
    for (const hexColor of ["#2e3440", "#24283b", "#3b4252", "#434c5e"]) {
      const out = xtermHex(q(hexColor));
      const rgb = parseHex(out);
      if (!rgb) throw new Error(out);
      expect(Math.max(rgb.r, rgb.g, rgb.b) - Math.min(rgb.r, rgb.g, rgb.b), hexColor).toBeLessThan(
        30,
      );
    }
  });

  it("does not turn light neutral tints into pink or yellow", () => {
    expect(q("#eee8d5")).toBeGreaterThanOrEqual(232); // was 224 (pink)
    expect(xtermHex(q("#FFEBE9"))).not.toBe("#ffffd7"); // was yellow
  });

  it("maps the gray ramp with the xterm formula", () => {
    expect(q("#eeeeee")).toBe(255);
    expect(q("#808080")).toBe(244);
    expect(q("#080808")).toBe(232);
    expect(q("#000000")).toBe(16);
    expect(q("#ffffff")).toBe(231);
  });

  it("uses a cube gray when it is nearer than a ramp step", () => {
    expect(q("#5f5f5f")).toBe(59);
    expect(q("#878787")).toBe(102);
  });

  it("returns 16..255 for corners of the RGB cube", () => {
    for (const r of [0, 128, 255]) {
      for (const g of [0, 128, 255]) {
        for (const b of [0, 128, 255]) {
          const i = rgbTo256(r, g, b);
          expect(i).toBeGreaterThanOrEqual(16);
          expect(i).toBeLessThanOrEqual(255);
        }
      }
    }
  });

  it("keeps the background tokens that must differ distinct after 256-color quantization", () => {
    for (const theme of listThemes()) {
      if (theme.name === "rylow-mono") continue;
      const r256 = new ThemeResolver({ theme, colorDepth: 8 });
      const bgOf = (tok: TokenName): string | undefined => {
        const v = r256.resolveStyle(tok)?.bg;
        if (!v) return undefined;
        return v.startsWith("$") ? theme.palette[v.slice(1)] : v;
      };
      const pairs: [TokenName, TokenName][] = [
        ["bg", "bg.panel"],
        ["bg", "bg.selection"],
        ["bg.panel", "bg.selection"],
        ["bg.panel", "bg.elevated"],
        ["bg.elevated", "bg.selection"],
        ["bg", "bg.elevated"],
        ["diff.add.bg", "diff.del.bg"],
      ];
      for (const [a, b] of pairs) {
        const x = bgOf(a);
        const y = bgOf(b);
        if (!x || !y) continue;
        expect(q(x), `${theme.name} ${a} vs ${b}`).not.toBe(q(y));
      }
    }
  });
});

describe("color depth 0 emits no SGR (GAP-TUI-INPUT-MODAL-AND-THEMES-04)", () => {
  it("formatAnsiOpen and formatAnsiClose return nothing", () => {
    const s = { fg: "#ff0000", bg: "#00ff00", bold: true, dim: true, inverse: true };
    expect(formatAnsiOpen(s, 0)).toBe("");
    expect(formatAnsiClose(s, 0)).toBe("");
    expect(formatAnsiClose(s, 0, true)).toBe("");
  });

  it("no token of any theme leaks an escape at depth 0", () => {
    for (const theme of listThemes()) {
      const r = new ThemeResolver({ theme, colorDepth: 0 });
      for (const tok of TOKEN_NAMES) {
        expect(r.formatText("x", tok), `${theme.name} ${tok}`).toBe("x");
      }
      expect(r.formatText("x", "error+bg.panel")).toBe("x");
      expect(r.formatLine([{ text: "a", style: "accent" }], { bg: "bg.panel", fillWidth: 5 })).toBe(
        "a",
      );
    }
  });

  it("still emits attributes and colors at depth 4, 8 and 24", () => {
    for (const depth of [4, 8, 24] as const) {
      const r = new ThemeResolver({ theme: "rylow-dark", colorDepth: depth });
      expect(r.formatText("x", "error")).toContain(ESC);
    }
  });
});

describe("ANSI color names keep the terminal palette slot (GAP-TUI-INPUT-MODAL-AND-THEMES-05)", () => {
  it("emits 30-37, 90-97, 40-47 and 100-107 at 4 and 24 bit", () => {
    for (const depth of [4, 24] as const) {
      expect(formatAnsiOpen({ fg: "red" }, depth)).toBe(`${ESC}[31m`);
      expect(formatAnsiOpen({ fg: "brightBlack" }, depth)).toBe(`${ESC}[90m`);
      expect(formatAnsiOpen({ bg: "blue" }, depth)).toBe(`${ESC}[44m`);
      expect(formatAnsiOpen({ bg: "brightWhite" }, depth)).toBe(`${ESC}[107m`);
    }
  });

  it("uses palette indices 0-15 at 256 colors", () => {
    expect(formatAnsiOpen({ fg: "red" }, 8)).toBe(`${ESC}[38;5;1m`);
    expect(formatAnsiOpen({ fg: "brightCyan" }, 8)).toBe(`${ESC}[38;5;14m`);
    expect(formatAnsiOpen({ bg: "green" }, 8)).toBe(`${ESC}[48;5;2m`);
  });

  it("still quantizes hex colors to the nearest ANSI slot at 16 colors", () => {
    expect(formatAnsiOpen({ fg: "#cd3131" }, 4)).toBe(`${ESC}[31m`);
    expect(formatAnsiOpen({ bg: "#cd3131" }, 4)).toBe(`${ESC}[41m`);
  });
});

describe("ASCII glyph replacement keeps widths (TUI-COMPONENTS-10)", () => {
  const glyphs = [..."┌┐└┘├┤┬┴┼─│╭╮╰╯━┃●○◐✓✗▲▼◀▶…→←•✔✖§±›▸▾·−–—⊘◆⚠↻↑↓⠋⣿“”‘’⎿✻❯⏸⏺"];

  it("every replacement occupies the same columns as the glyph", () => {
    for (const g of glyphs) {
      const out = toAscii(g);
      expect(/^[\x20-\x7e]+$/.test(out), `${g} -> ${out}`).toBe(true);
      expect(stringWidth(out), `${g} -> ${out}`).toBe(stringWidth(g));
    }
  });

  it("a truncated box row keeps its right border in column", () => {
    const row = "│ npm run build -- --very-long-argument… │";
    expect(stringWidth(toAscii(row))).toBe(stringWidth(row));
    expect(toAscii(row).endsWith("|")).toBe(true);
  });

  it("uses the spec fallbacks for status glyphs", () => {
    expect(toAscii("✓")).toBe("+");
    expect(toAscii("✗")).toBe("x");
    expect(toAscii("⎿")).toBe("L");
    expect(toAscii("●")).toBe("*");
  });

  it("leaves CJK and plain ASCII alone", () => {
    expect(toAscii("日本語 abc")).toBe("日本語 abc");
    expect(toAscii("")).toBe("");
  });
});

describe("themes", () => {
  it("safe is the high-contrast theme and never separates success and error by red/green alone", () => {
    expect(getTheme("safe")).toBe(getTheme("high-contrast"));
    const t = getTheme("safe");
    const pal = t.palette;
    const hexOf = (v: string | undefined) =>
      (v?.startsWith("$") ? pal[v.slice(1)] : v) ?? "#000000";
    const ok = parseHex(hexOf(t.tokens.success?.fg));
    const bad = parseHex(hexOf(t.tokens.error?.fg));
    if (!ok || !bad) throw new Error("colors");
    // Success is blue-dominant, error is red-dominant: never a green/red pair.
    expect(ok.b).toBeGreaterThan(ok.r);
    expect(ok.b).toBeGreaterThanOrEqual(ok.g);
    expect(bad.r).toBeGreaterThan(bad.b);
    expect(t.tokens.error?.bold).toBe(true);
  });

  it("high-contrast uses no dim text and no gray borders at 16 colors (TUI-COMPONENTS-23)", () => {
    const t = getTheme("high-contrast");
    expect(t.ansi16).toBeDefined();
    for (const [name, style] of Object.entries(t.ansi16 ?? {})) {
      expect(style.dim, name).not.toBe(true);
    }
    const r = new ThemeResolver({ theme: t, colorDepth: 4 });
    expect(r.resolveStyle("border")?.fg).toBe("brightWhite");
    expect(r.resolveStyle("text.muted")?.dim).toBeUndefined();
  });

  it("16-color approval modes and risk levels stay distinct (GAP-...-08/09)", () => {
    for (const theme of listThemes()) {
      if (theme.name === "rylow-mono") continue;
      const r = new ThemeResolver({ theme, colorDepth: 4 });
      const sig = (tok: string) => JSON.stringify(r.resolveStyle(tok));
      const modes = ["auto-edit", "auto", "yolo"].map((m) => sig(`status.mode.${m}`));
      expect(new Set(modes).size, `${theme.name} modes`).toBe(3);
      expect(sig("risk.r2"), `${theme.name} r2/r3`).not.toBe(sig("risk.r3"));
      expect(sig("status.segment.ctx.warn"), `${theme.name} ctx`).not.toBe(
        sig("status.segment.ctx.crit"),
      );
    }
  });

  it("16-color diff rows draw no background that would hide the text (GAP-...-10)", () => {
    for (const theme of listThemes()) {
      if (theme.name === "rylow-mono") continue;
      const r = new ThemeResolver({ theme, colorDepth: 4 });
      expect(r.resolveStyle("diff.add.bg")?.bg).toBeUndefined();
      expect(r.resolveStyle("diff.del.bg")?.bg).toBeUndefined();
    }
  });

  it("solarized selection stands out from the background (GAP-...-06)", () => {
    const lum = (hexColor: string): number => {
      const c = parseHex(hexColor);
      if (!c) return 0;
      const f = (v: number) => {
        const s = v / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
    };
    const ratio = (a: string, b: string) => {
      const x = lum(a);
      const y = lum(b);
      return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
    };
    for (const name of ["solarized-dark", "solarized-light"]) {
      const t = getTheme(name);
      const bg = t.palette.night as string;
      expect(ratio(t.tokens["bg.selection"]?.bg as string, bg), name).toBeGreaterThanOrEqual(1.25);
    }
  });

  it("solarized text levels are visibly distinct (GAP-...-07)", () => {
    for (const name of ["solarized-dark", "solarized-light"]) {
      const p = getTheme(name).palette;
      const sum = (k: string) => {
        const v = parseHex(p[k] as string);
        return v ? v.r + v.g + v.b : 0;
      };
      expect(Math.abs(sum("ink") - sum("dim")), `${name} ink/dim`).toBeGreaterThanOrEqual(30);
      expect(Math.abs(sum("dim") - sum("subtle")), `${name} dim/subtle`).toBeGreaterThanOrEqual(20);
    }
  });
});

describe("auto theme", () => {
  const light = { r: 250, g: 250, b: 250 };
  const dark = { r: 10, g: 10, b: 10 };

  it("is the default and follows the terminal background, dark when unknown", () => {
    expect(themeNeedsBackground(undefined)).toBe(true);
    expect(themeNeedsBackground("")).toBe(true);
    expect(buildTheme(undefined, { background: light }).theme.name).toBe("rylow-light");
    expect(buildTheme(undefined, { background: dark }).theme.name).toBe("rylow-dark");
    expect(buildTheme(undefined).theme.name).toBe("rylow-dark");
    expect(buildTheme("auto", { background: light }).theme.name).toBe("rylow-light");
  });

  it("accepts the safe alias", () => {
    expect(buildTheme("safe").theme.name).toBe("high-contrast");
  });

  it("a custom auto theme extending dark or light switches with the background (TUI-COMPONENTS-27)", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-theme-"));
    try {
      fs.mkdirSync(path.join(home, "themes"));
      fs.writeFileSync(
        path.join(home, "themes", "mine.json"),
        JSON.stringify({ name: "mine", extends: "dark", appearance: "auto" }),
      );
      const { themes, warnings } = loadUserThemes(home);
      expect(warnings).toEqual([]);
      expect(buildTheme("mine", { custom: themes, background: light }).theme.palette.paper).toBe(
        getTheme("rylow-light").palette.paper,
      );
      expect(buildTheme("mine", { custom: themes, background: dark }).theme.palette.night).toBe(
        getTheme("rylow-dark").palette.night,
      );
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("custom theme color validation (TUI-COMPONENTS-28)", () => {
  function load(spec: unknown): { warnings: string[]; count: number } {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-theme-"));
    try {
      fs.mkdirSync(path.join(home, "themes"));
      fs.writeFileSync(path.join(home, "themes", "t.json"), JSON.stringify(spec));
      const r = loadUserThemes(home);
      return { warnings: r.warnings, count: r.themes.length };
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  }

  it("warns about unusable colors and unknown palette references", () => {
    const { warnings, count } = load({
      name: "t",
      palette: { purple: "#6F42C1" },
      tokens: {
        accent: { fg: "$purpel" },
        error: { fg: "orange" },
        warning: { fg: "#12345" },
        "bg.panel": { bg: "$purple" },
        text: { fg: "red" },
      },
    });
    expect(count).toBe(1);
    expect(warnings.some((w) => w.includes('"accent"') && w.includes("$purpel"))).toBe(true);
    expect(warnings.some((w) => w.includes('"error"') && w.includes("orange"))).toBe(true);
    expect(warnings.some((w) => w.includes('"warning"') && w.includes("#12345"))).toBe(true);
    expect(warnings.some((w) => w.includes('"bg.panel"'))).toBe(false);
    expect(warnings.some((w) => w.includes('"text"'))).toBe(false);
  });

  it("accepts palette names of a built-in parent and ignores a custom parent's", () => {
    expect(
      load({ name: "t", extends: "nord", tokens: { accent: { fg: "$sky" } } }).warnings,
    ).toEqual([]);
    expect(
      load({ name: "t", extends: "other-custom", tokens: { accent: { fg: "$anything" } } })
        .warnings,
    ).toEqual([]);
  });
});

describe("welcome box", () => {
  const widthOf = (l: { text: string }[]) => l.reduce((n, s) => n + stringWidth(s.text), 0);

  it("draws a rounded box with welcome, hint and cwd", () => {
    const rows = text(renderWelcomeBox({ cwd: "~/proj", model: "gpt-6.1", cols: 80 }));
    expect(rows).toHaveLength(6);
    expect(rows[0]?.startsWith("╭")).toBe(true);
    expect(rows[0]?.endsWith("╮")).toBe(true);
    expect(rows[5]?.startsWith("╰")).toBe(true);
    expect(rows[5]?.endsWith("╯")).toBe(true);
    const joined = rows.join("\n");
    expect(joined).toContain("✻ Welcome to Rylow");
    expect(joined).toContain("/help for help · /model to switch model");
    expect(joined).toContain("cwd: ~/proj");
  });

  it("says what to do when no model is set", () => {
    const joined = text(renderWelcomeBox({ cwd: "~", cols: 80 })).join("\n");
    expect(joined).toContain("No model yet · type /connect to add one");
  });

  it("an explicit hint replaces the default", () => {
    const joined = text(renderWelcomeBox({ cwd: "~", cols: 80, hint: "custom hint" })).join("\n");
    expect(joined).toContain("custom hint");
  });

  it("every row has the same width and fits 12, 20, 40, 80 and 200 columns", () => {
    const long =
      "C:\\Users\\Someone With Spaces\\projects\\a-very-long-project-name\\packages\\deep\\src";
    for (const cols of [12, 20, 40, 80, 200]) {
      for (const model of [undefined, "m"]) {
        for (const ascii of [false, true]) {
          const lines = renderWelcomeBox({ cwd: long, model, cols, ascii });
          const w0 = widthOf(lines[0] ?? []);
          expect(w0, `cols ${cols}`).toBeLessThanOrEqual(Math.max(8, cols - 1));
          expect(w0).toBeLessThanOrEqual(WELCOME_BOX_MAX_COLUMNS);
          for (const l of lines) expect(widthOf(l), `cols ${cols}`).toBe(w0);
        }
      }
    }
  });

  it("cuts a long path in the middle with an ellipsis, keeping head and tail", () => {
    const joined = text(
      renderWelcomeBox({ cwd: "/home/user/projects/deeply/nested/app", cols: 40 }),
    ).join("\n");
    expect(joined).toContain("…");
    expect(joined).toContain("/home");
    expect(joined).toContain("/app");
  });

  it("falls back to a short hint on a 40-column terminal instead of cutting words", () => {
    const rows = text(renderWelcomeBox({ cwd: "~", cols: 40 })).join("\n");
    expect(rows).toContain("No model · /connect");
    const withModel = text(renderWelcomeBox({ cwd: "~", model: "m", cols: 40 })).join("\n");
    expect(withModel).toContain("/help · /model");
  });

  it("ASCII mode uses + - | and only ASCII characters", () => {
    const rows = text(
      renderWelcomeBox({ cwd: "C:\\Users\\Raiyan-SK\\proj", model: "m", cols: 40, ascii: true }),
    );
    expect(rows[0]).toMatch(/^\+-+\+$/);
    expect(rows[5]).toMatch(/^\+-+\+$/);
    expect(rows[1]?.startsWith("| ")).toBe(true);
    expect(rows[1]?.endsWith(" |")).toBe(true);
    for (const r of rows) expect(/^[\x20-\x7e]+$/.test(r), r).toBe(true);
    expect(rows.join("\n")).toContain("* Welcome to Rylow");
  });

  it("handles CJK and emoji in the path without breaking the frame", () => {
    for (const cwd of [
      "~/日本語/プロジェクト/とても長い名前のフォルダ",
      "~/👨‍👩‍👧‍👦/family/projects/x",
    ]) {
      const lines = renderWelcomeBox({ cwd, cols: 40 });
      const w = widthOf(lines[0] ?? []);
      for (const l of lines) expect(widthOf(l)).toBe(w);
    }
  });

  it("handles an empty cwd", () => {
    const lines = renderWelcomeBox({ cwd: "", cols: 40 });
    expect(text(lines).join("\n")).toContain("cwd: ");
  });
});

describe("logo (wizard only)", () => {
  const ctx = (width: number, unicode: "full" | "ascii" = "full") =>
    ({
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
    }) as never;

  it("renderBanner stays an alias of renderLogo", () => {
    expect(renderBanner).toBe(renderLogo);
  });

  it("shows the whole wordmark when it fits and a one-line title when it does not (TUI-COMPONENTS-25)", () => {
    const wide = text(renderLogo({ model: "m", mode: "ask" }, ctx(60))).join("\n");
    expect(wide).toContain("██████");
    for (const width of [21, 30, 40, 43]) {
      const rows = text(renderLogo({ model: "m", mode: "ask" }, ctx(width)));
      const joined = rows.join("\n");
      expect(joined, `width ${width}`).not.toContain("██");
      expect(joined).toContain("RYLOW");
      for (const r of rows) expect(stringWidth(r), `width ${width}`).toBeLessThanOrEqual(width - 1);
    }
  });

  it("the ASCII logo title below 44 columns has no Unicode", () => {
    const rows = text(renderLogo({ model: "m" }, ctx(30, "ascii")));
    expect(rows.join("\n")).toContain("* RYLOW");
  });

  it("the compact box has equal-width rows with matching corners (TUI-COMPONENTS-24)", () => {
    for (const width of [40, 80, 200]) {
      for (const unicode of ["full", "ascii"] as const) {
        const lines = renderLogo(
          { compact: true, model: "anthropic/claude-sonnet-5-5" },
          ctx(width, unicode),
        );
        const rows = text(lines);
        const w = stringWidth(rows[0] ?? "");
        expect(w).toBeLessThanOrEqual(width - 1);
        for (const r of rows) expect(stringWidth(r)).toBe(w);
        expect(rows[0]?.[0]).toBe(unicode === "ascii" ? "+" : "╭");
        expect(rows[rows.length - 1]?.endsWith(unicode === "ascii" ? "+" : "╯")).toBe(true);
        expect(rows[1]?.endsWith(unicode === "ascii" ? "|" : "│")).toBe(true);
      }
    }
  });
});

describe("NO_COLOR on a real TTY keeps attributes (GAP-TUI-INPUT-MODAL-AND-THEMES-04)", () => {
  it("depth 0 with attributes emits bold/inverse/underline but no color", () => {
    const r = new ThemeResolver({ theme: "rylow-dark", colorDepth: 0, attributes: true });
    expect(r.formatText("x", "prompt.cursor")).toBe("[7mx[0m");
    const err = r.formatText("bad", "error");
    expect(err).toBe("[1mbad[0m");
  });

  it("depth 0 without attributes (plain, piped) stays escape-free", () => {
    const r = new ThemeResolver({ theme: "rylow-dark", colorDepth: 0 });
    expect(r.formatText("x", "prompt.cursor")).toBe("x");
    expect(r.formatText("bad", "error")).toBe("bad");
  });
});
