import type { StyledSpan } from "../renderer/interface.js";
import { resolveColorRgb } from "./palette.js";
import { listThemes } from "./themes/index.js";
import type { Theme, TokenName } from "./tokens.js";

/** What a picker shows next to a theme name: its background and six of its colors. */
export interface ThemeSwatch {
  /** The theme's background (#RRGGBB); undefined for a theme that has none (mono). */
  bg?: string | undefined;
  /** Accent, second accent, success, warning, error and text, as #RRGGBB. */
  colors: string[];
}

export type ThemeGroup = "Auto" | "Dark" | "Light" | "Accessible";

export interface ThemePickerEntry {
  /** What /theme and ui.theme take. */
  id: string;
  label: string;
  group: ThemeGroup;
  description: string;
  swatch?: ThemeSwatch | undefined;
}

const SWATCH_TOKENS: TokenName[] = [
  "accent",
  "accent.secondary",
  "success",
  "warning",
  "error",
  "text",
];

const hex = (rgb: { r: number; g: number; b: number }): string =>
  `#${[rgb.r, rgb.g, rgb.b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;

/** The swatch of a theme: its tokens resolved to plain hex colors. */
export function themeSwatch(theme: Theme): ThemeSwatch {
  const colorOf = (token: TokenName, part: "fg" | "bg"): string | undefined => {
    const ref = theme.tokens[token]?.[part];
    const rgb = ref ? resolveColorRgb(ref, theme.palette) : null;
    return rgb ? hex(rgb) : undefined;
  };
  const colors: string[] = [];
  for (const token of SWATCH_TOKENS) {
    const c = colorOf(token, "fg");
    if (c) colors.push(c);
  }
  return { bg: colorOf("bg", "bg"), colors };
}

/** Name in pickers: the short names people type. */
const PICKER_ID: Record<string, string> = {
  "rylow-dark": "dark",
  "rylow-light": "light",
  "rylow-mono": "mono",
};

const DESCRIPTIONS: Record<string, string> = {
  dark: "Rylow, deep blue-black",
  light: "Rylow, soft white",
  oled: "Pure black, for OLED screens",
  "tokyo-night": "Cool blue and purple",
  nord: "Arctic blue-gray",
  "solarized-dark": "Low contrast, teal base",
  "solarized-light": "Warm paper, low contrast",
  "catppuccin-mocha": "Soft pastels on dark mauve",
  "catppuccin-latte": "Soft pastels on cream",
  dracula: "Purple, pink and green",
  "gruvbox-dark": "Warm retro browns",
  "gruvbox-light": "Warm retro paper",
  "rose-pine": "Muted rose and iris",
  "rose-pine-dawn": "Muted rose on warm cream",
  "one-dark": "Atom's classic dark",
  "github-dark": "GitHub's dark",
  "github-light": "GitHub's light",
  "kanagawa-wave": "Ink and waves, muted",
  "everforest-dark": "Calm forest green",
  "high-contrast": "Strong contrast, color-blind safe",
  mono: "No colors",
};

/**
 * Every built-in theme for a picker, in display order: auto, then dark themes,
 * then light ones, then the accessible ones (high contrast, mono). Custom
 * themes are added by the caller.
 */
export function themePickerEntries(): ThemePickerEntry[] {
  const entries: ThemePickerEntry[] = [
    {
      id: "auto",
      label: "auto",
      group: "Auto",
      description: "Light or dark, following your terminal",
    },
  ];
  const themes = listThemes();
  const make = (theme: Theme, group: ThemeGroup): ThemePickerEntry => {
    const id = PICKER_ID[theme.name] ?? theme.name;
    const swatch = themeSwatch(theme);
    return {
      id,
      label: id,
      group,
      description: DESCRIPTIONS[id] ?? theme.displayName,
      swatch: swatch.colors.length > 0 ? swatch : undefined,
    };
  };
  const special = new Set(["high-contrast", "rylow-mono"]);
  for (const t of themes)
    if (t.appearance === "dark" && !special.has(t.name)) entries.push(make(t, "Dark"));
  for (const t of themes) if (t.appearance === "light") entries.push(make(t, "Light"));
  for (const t of themes) if (special.has(t.name)) entries.push(make(t, "Accessible"));
  return entries;
}

/**
 * The swatch as styled spans: a background-colored cell, then one dot per color
 * on the theme's own background. Width is 1 + 2 per color. `ascii` draws dots as *.
 */
export function swatchSpans(swatch: ThemeSwatch, ascii = false): StyledSpan[] {
  const bg = swatch.bg ? `+bg=${swatch.bg}` : "";
  const dot = ascii ? "*" : "●";
  const spans: StyledSpan[] = [{ text: " ", style: swatch.bg ? `bg=${swatch.bg}` : undefined }];
  for (const color of swatch.colors) {
    spans.push({ text: `${dot} `, style: `fg=${color}${bg}` });
  }
  return spans;
}

/** Columns a swatch takes. */
export function swatchWidth(swatch: ThemeSwatch): number {
  return 1 + swatch.colors.length * 2;
}
