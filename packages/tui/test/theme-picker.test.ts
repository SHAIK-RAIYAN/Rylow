import { describe, expect, it } from "vitest";
import { createSelectorState, selectorComponent } from "../src/components/selector.js";
import type { RenderCtx } from "../src/components/types.js";
import { swatchSpans, themePickerEntries, themeSwatch } from "../src/theme/picker.js";
import { ThemeResolver } from "../src/theme/resolver.js";
import { getBuiltInTheme, getTheme, listThemes } from "../src/theme/themes/index.js";

describe("theme picker entries", () => {
  it("lists auto, then dark, light and accessible themes, every built-in once", () => {
    const entries = themePickerEntries();
    expect(entries[0]?.id).toBe("auto");
    expect(entries.length).toBe(listThemes().length + 1);
    const groups = entries.map((e) => e.group);
    expect([...new Set(groups)]).toEqual(["Auto", "Dark", "Light", "Accessible"]);
    // Every entry is something /theme accepts, and the group matches the theme's appearance.
    for (const e of entries.slice(1)) {
      const theme = getBuiltInTheme(e.id);
      expect(theme, e.id).toBeDefined();
      if (e.group === "Light") expect(theme?.appearance).toBe("light");
      if (e.group === "Dark") expect(theme?.appearance).toBe("dark");
      expect(e.description.length, e.id).toBeGreaterThan(3);
    }
    expect(new Set(entries.map((e) => e.id)).size).toBe(entries.length);
  });

  it("gives each colored theme a swatch of its own: background plus six colors", () => {
    const nord = themeSwatch(getTheme("nord"));
    expect(nord.bg).toBe("#2e3440");
    expect(nord.colors).toHaveLength(6);
    for (const c of nord.colors) expect(c).toMatch(/^#[0-9a-f]{6}$/);
    expect(themePickerEntries().find((e) => e.id === "mono")?.swatch).toBeUndefined();
    const spans = swatchSpans(nord);
    expect(spans.map((s) => s.text).join("")).toBe(` ${"● ".repeat(6)}`);
    expect(
      swatchSpans(nord, true)
        .map((s) => s.text)
        .join(""),
    ).toBe(` ${"* ".repeat(6)}`);
  });

  it("literal swatch colors resolve at every color depth", () => {
    const style = "fg=#a6e3a1+bg=#1e1e2e";
    const full = new ThemeResolver({ theme: "nord", colorDepth: 24 }).formatText("x", style);
    expect(full).toContain("38;2;166;227;161");
    expect(full).toContain("48;2;30;30;46");
    expect(new ThemeResolver({ theme: "nord", colorDepth: 8 }).formatText("x", style)).toContain(
      "38;5;",
    );
    expect(new ThemeResolver({ theme: "nord", colorDepth: 0 }).formatText("x", style)).toBe("x");
  });
});

describe("selector with groups and swatches", () => {
  const ctx: RenderCtx = {
    width: 80,
    height: 30,
    caps: {
      colorDepth: 24,
      unicode: "full",
      synchronizedOutput: false,
      kittyKeyboard: false,
      bracketedPaste: false,
      hyperlinks: false,
    },
    theme: new ThemeResolver({ theme: "dracula", colorDepth: 24 }),
  };

  it("draws a heading per group and aligns the swatches after the longest label", () => {
    const items = themePickerEntries().map((e) => ({
      id: e.id,
      label: e.label,
      description: e.description,
      group: e.group,
      swatch: e.swatch,
    }));
    const state = createSelectorState("Select Terminal Theme", items, 30);
    const rows = selectorComponent
      .render(state, ctx)
      .map((line) => line.map((s) => s.text).join(""));
    const heading = (name: string) => rows.findIndex((r) => r.includes(`│ ${name}`));
    expect(heading("Dark")).toBeGreaterThan(0);
    expect(heading("Light")).toBeGreaterThan(heading("Dark"));
    const dots = rows.filter((r) => r.includes("● ● ● ● ● ●"));
    expect(dots.length).toBe(items.filter((i) => i.swatch).length);
    // The dots start in the same column on every row.
    const cols = new Set(dots.map((r) => r.indexOf("●")));
    expect(cols.size).toBe(1);
  });
});
