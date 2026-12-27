import type { Theme } from "../tokens.js";
import { highContrastTheme } from "./high-contrast.js";
import { nordTheme } from "./nord.js";
import { oledTheme } from "./oled.js";
import { rylowDarkTheme } from "./rylow-dark.js";
import { rylowLightTheme } from "./rylow-light.js";
import { rylowMonoTheme } from "./rylow-mono.js";
import { solarizedDarkTheme } from "./solarized-dark.js";
import { solarizedLightTheme } from "./solarized-light.js";
import { tokyoNightTheme } from "./tokyo-night.js";

export * from "./high-contrast.js";
export * from "./nord.js";
export * from "./oled.js";
export * from "./rylow-dark.js";
export * from "./rylow-light.js";
export * from "./rylow-mono.js";
export * from "./solarized-dark.js";
export * from "./solarized-light.js";
export * from "./tokyo-night.js";

const BUILT_IN_THEMES: Record<string, Theme> = {
  "rylow-dark": rylowDarkTheme,
  "rylow-light": rylowLightTheme,
  "rylow-mono": rylowMonoTheme,
  dark: rylowDarkTheme,
  light: rylowLightTheme,
  mono: rylowMonoTheme,
  "tokyo-night": tokyoNightTheme,
  tokyonight: tokyoNightTheme,
  nord: nordTheme,
  oled: oledTheme,
  "rylow-oled": oledTheme,
  black: oledTheme,
  "solarized-dark": solarizedDarkTheme,
  "solarized-light": solarizedLightTheme,
  "high-contrast": highContrastTheme,
  contrast: highContrastTheme,
  /** Colorblind-safe: the high-contrast theme (blue for success, red plus symbols for errors). */
  safe: highContrastTheme,
};

/** A built-in theme by name or alias, or undefined. */
export function getBuiltInTheme(name: string): Theme | undefined {
  return BUILT_IN_THEMES[name.toLowerCase().trim()];
}

export function getTheme(name = "rylow-dark"): Theme {
  return getBuiltInTheme(name) ?? rylowDarkTheme;
}

export function listThemes(): Theme[] {
  return [
    rylowDarkTheme,
    rylowLightTheme,
    oledTheme,
    tokyoNightTheme,
    nordTheme,
    solarizedDarkTheme,
    solarizedLightTheme,
    highContrastTheme,
    rylowMonoTheme,
  ];
}
