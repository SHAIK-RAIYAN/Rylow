import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { detectCaps } from "../src/caps/detect.js";
import { backgroundFromEnv } from "../src/caps/probe.js";
import { PiTuiRenderer } from "../src/renderer/adapter-pitui.js";
import {
  appearanceFromBackground,
  applyColorOverrides,
  buildTheme,
  loadUserThemes,
  MAX_THEME_EXTENDS_DEPTH,
  makeThemeLookup,
  resolveThemeChain,
  themeNeedsBackground,
} from "../src/theme/custom.js";
import { ThemeResolver } from "../src/theme/resolver.js";
import { getTheme } from "../src/theme/themes/index.js";
import { type Theme, TOKEN_NAMES } from "../src/theme/tokens.js";
import { createVirtualTerm, ttyCaps } from "./helpers/virtual-term.js";

const makeTheme = (name: string, over: Partial<Theme> = {}): Theme => ({
  name,
  displayName: name,
  version: 1,
  appearance: "dark",
  palette: {},
  tokens: {},
  ...over,
});

const ESC = String.fromCharCode(27);
const SGR = new RegExp(`${ESC}\\[[0-9;]*m`, "g");

describe("ansi16 overrides (P12-T01)", () => {
  const theme = makeTheme("t", {
    tokens: { accent: { fg: "#ff0000" } },
    ansi16: { accent: { fg: "cyan" } },
  });

  it("at 16 colors the ansi16 entry wins over the token", () => {
    const r = new ThemeResolver({ theme, colorDepth: 4 });
    expect(r.formatText("x", "accent")).toBe("\x1b[36mx\x1b[0m");
  });

  it("at 24-bit the token is used", () => {
    const r = new ThemeResolver({ theme, colorDepth: 24 });
    expect(r.formatText("x", "accent")).toContain("38;2;255;0;0");
  });

  it("every built-in theme defines the new tokens", () => {
    for (const name of ["rylow-dark", "rylow-light", "nord", "tokyo-night", "high-contrast"]) {
      const t = getTheme(name);
      for (const tok of ["md.heading", "md.link", "syntax.keyword", "spinner", "border.default"]) {
        expect(t.tokens[tok as keyof typeof t.tokens], `${name} ${tok}`).toBeDefined();
      }
      expect(t.ansi16, name).toBeDefined();
    }
    expect(TOKEN_NAMES).toContain("syntax.punctuation");
  });
});

describe("extends and appearance (P12-T01)", () => {
  it("a child theme overrides only the tokens it names", () => {
    const child = makeTheme("mine", {
      extends: "nord",
      tokens: { "prompt.symbol": { fg: "#123456" } },
    });
    const flat = resolveThemeChain(child, makeThemeLookup([child]));
    const nord = getTheme("nord");
    expect(flat.tokens["prompt.symbol"]).toEqual({ fg: "#123456" });
    expect(flat.tokens.accent).toEqual(nord.tokens.accent);
    expect(flat.palette.sky).toBe(nord.palette.sky);
    expect(flat.name).toBe("mine");
  });

  it("a child's color also reaches 16-color terminals", () => {
    const child = makeTheme("mine", {
      extends: "rylow-dark",
      tokens: { accent: { fg: "#00ff00" } },
    });
    const flat = resolveThemeChain(child, makeThemeLookup([child]));
    expect(flat.ansi16?.accent).toBeUndefined();
  });

  it("detects a cycle and an over-long chain, and buildTheme falls back with a warning", () => {
    const a = makeTheme("a", { extends: "b" });
    const b = makeTheme("b", { extends: "a" });
    expect(() => resolveThemeChain(a, makeThemeLookup([a, b]))).toThrow(/cycle/);
    const built = buildTheme("a", { custom: [a, b] });
    expect(built.warning).toMatch(/cycle/);
    expect(built.theme.name).toBe("rylow-dark");

    const chain: Theme[] = [];
    for (let i = 0; i <= MAX_THEME_EXTENDS_DEPTH + 1; i++) {
      chain.push(
        makeTheme(`c${i}`, { extends: i < MAX_THEME_EXTENDS_DEPTH + 1 ? `c${i + 1}` : "nord" }),
      );
    }
    expect(() => resolveThemeChain(chain[0] as Theme, makeThemeLookup(chain))).toThrow(/deep/);
  });

  it("auto picks the light or dark twin from the terminal background", () => {
    expect(buildTheme("auto", { background: { r: 250, g: 250, b: 250 } }).theme.name).toBe(
      "rylow-light",
    );
    expect(buildTheme("auto", { background: { r: 10, g: 10, b: 10 } }).theme.name).toBe(
      "rylow-dark",
    );
    expect(buildTheme("auto").theme.name).toBe("rylow-dark");
    const custom = makeTheme("followme", { extends: "rylow-dark", appearance: "auto" });
    const light = buildTheme("followme", {
      custom: [custom],
      background: { r: 255, g: 255, b: 255 },
    });
    expect(light.theme.tokens.text).toEqual(getTheme("rylow-light").tokens.text);
    expect(themeNeedsBackground("auto")).toBe(true);
    expect(themeNeedsBackground("followme", [custom])).toBe(true);
    expect(themeNeedsBackground("nord")).toBe(false);
    expect(appearanceFromBackground(undefined)).toBe("dark");
  });

  it("reads COLORFGBG as a background fallback", () => {
    expect(appearanceFromBackground(backgroundFromEnv({ COLORFGBG: "0;15" }))).toBe("light");
    expect(appearanceFromBackground(backgroundFromEnv({ COLORFGBG: "15;0" }))).toBe("dark");
    expect(backgroundFromEnv({})).toBeUndefined();
  });
});

describe("custom theme files (P12-T01)", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-themes-"));
  const dir = path.join(home, "themes");
  fs.mkdirSync(dir);
  fs.writeFileSync(
    path.join(dir, "good.json"),
    JSON.stringify({
      name: "good",
      extends: "nord",
      palette: { pink: "#ff66cc" },
      tokens: { accent: { fg: "$pink", bold: true }, "not.a.token": { fg: "#000" } },
    }),
  );
  fs.writeFileSync(path.join(dir, "broken.json"), "{ nope");
  fs.writeFileSync(path.join(dir, "badshape.json"), JSON.stringify({ name: "x y", tokens: 3 }));
  fs.writeFileSync(
    path.join(dir, "badcolor.json"),
    JSON.stringify({ name: "c", palette: { a: "red" } }),
  );

  it("loads valid themes and skips invalid files with warnings instead of crashing", () => {
    const { themes, warnings } = loadUserThemes(home);
    expect(themes.map((t) => t.name)).toEqual(["good"]);
    expect(warnings.some((w) => w.includes("broken.json") && /JSON/.test(w))).toBe(true);
    expect(warnings.some((w) => w.includes("badshape.json"))).toBe(true);
    expect(warnings.some((w) => w.includes("badcolor.json"))).toBe(true);
    expect(warnings.some((w) => w.includes("not.a.token"))).toBe(true);
    const built = buildTheme("good", { custom: themes });
    const r = new ThemeResolver({ theme: built.theme, colorDepth: 24 });
    expect(r.formatText("x", "accent")).toContain("38;2;255;102;204");
  });

  it("a missing themes directory is not an error", () => {
    expect(loadUserThemes(path.join(home, "nowhere"))).toEqual({ themes: [], warnings: [] });
  });
});

describe("ui.colors overrides (P12-T01)", () => {
  it("ui.colors.accent changes prompt.symbol, border.focus and role.user, keeping bold", () => {
    const base = getTheme("rylow-dark");
    const out = applyColorOverrides(base, { accent: "#9D7CFF" });
    expect(out.tokens["prompt.symbol"]?.fg).toBe("#9D7CFF");
    expect(out.tokens["prompt.symbol"]?.bold).toBe(true);
    expect(out.tokens["border.focus"]?.fg).toBe("#9D7CFF");
    expect(out.tokens["role.user"]?.fg).toBe("#9D7CFF");
    expect(base.tokens["prompt.symbol"]?.fg).not.toBe("#9D7CFF");
    // 16-color terminals follow the override too.
    expect(out.ansi16?.["prompt.symbol"]).toBeUndefined();
    const r = new ThemeResolver({ theme: out, colorDepth: 24 });
    expect(r.formatText(">", "prompt.symbol")).toContain("38;2;157;124;255");
  });

  it("background applies to panels only, null and absent change nothing", () => {
    const base = getTheme("rylow-dark");
    const out = applyColorOverrides(base, { background: "#101010", accent: null });
    expect(out.tokens["bg.panel"]?.bg).toBe("#101010");
    expect(out.tokens["md.codeBlock.bg"]?.bg).toBe("#101010");
    expect(out.tokens.bg).toEqual(base.tokens.bg);
    expect(applyColorOverrides(base, { accent: null })).toBe(base);
  });
});

describe("background colors in formatLine (P12-T01)", () => {
  const r = new ThemeResolver({ theme: "rylow-dark", colorDepth: 24 });
  const line = [
    { text: "ab", style: "accent" },
    { text: "cd" },
    { text: "ef", style: "tool.error" },
  ];

  it("re-emits the background after every span close and pads to fillWidth", () => {
    const out = r.formatLine(line, { bg: "status.bg", fillWidth: 10 });
    const closes = out.split("\x1b[22;23;24;27;29;39m").length - 1;
    expect(closes).toBeGreaterThanOrEqual(2);
    const parts = out.split("\x1b[22;23;24;27;29;39m").slice(1);
    for (const part of parts) expect(part.startsWith("\x1b[48;2;")).toBe(true);
    expect(out.startsWith("\x1b[48;2;")).toBe(true);
    // 6 columns of text, 4 of padding.
    expect(out.replace(SGR, "")).toBe(`abcdef${" ".repeat(4)}`);
  });

  it("draws no background and adds no padding without color", () => {
    const mono = new ThemeResolver({ theme: "rylow-dark", colorDepth: 0 });
    expect(mono.formatLine(line, { bg: "status.bg", fillWidth: 10 })).not.toMatch(/48;/);
    expect(mono.formatLine(line, { bg: "status.bg", fillWidth: 10 }).replace(SGR, "")).toBe(
      "abcdef",
    );
  });

  it("composite styles put a foreground token on a background token", () => {
    const out = r.formatText("x", "accent+bg.selection");
    expect(out).toContain(`${ESC}[1;38;2;`);
    expect(out).toContain(";48;2;");
  });
});

describe("ASCII mode (P12-T01)", () => {
  it("forceAscii switches the capability even on a UTF-8 locale", () => {
    expect(detectCaps({ LANG: "en_US.UTF-8" }, { isTTY: true, forceAscii: true }).unicode).toBe(
      "ascii",
    );
    expect(detectCaps({ LANG: "en_US.UTF-8" }, { isTTY: true, platform: "linux" }).unicode).toBe(
      "full",
    );
  });

  it("the renderer draws only ASCII and still clips to the width", async () => {
    const vt = createVirtualTerm(30, 8);
    const r = new PiTuiRenderer(ttyCaps({ unicode: "ascii" }), {
      stdout: vt.out,
      cols: 30,
      rows: 8,
    });
    await r.start();
    r.render({
      committed: [[{ text: "› hi · ✓ done ▸ x" }]],
      live: [[{ text: `╭─ box ─╮ ${"…".repeat(40)}` }], [{ text: "│ ⠹ spin │" }]],
    });
    await vt.flush();
    for (const row of vt.content()) {
      expect(row).toMatch(/^[\x20-\x7e]*$/);
      expect(row.length).toBeLessThanOrEqual(29);
    }
    expect(vt.content()[0]).toBe("> hi - [v] done > x");
  });
});

describe("ui settings schema (P12-T01)", () => {
  it("accepts hex colors and null, rejects anything else", async () => {
    const { settingsSchema } = await import("@rylow/protocol");
    const ok = settingsSchema.parse({ ui: { colors: { accent: "#9D7CFF", background: null } } });
    expect(ok.ui.colors.accent).toBe("#9D7CFF");
    expect(ok.ui.ascii).toBe(false);
    expect(ok.ui.showReasoning).toBe("collapsed");
    expect(settingsSchema.safeParse({ ui: { colors: { accent: "purple" } } }).success).toBe(false);
    expect(settingsSchema.safeParse({ ui: { colors: { nope: "#fff" } } }).success).toBe(false);
  });
});
