import type { Theme } from "../tokens.js";
import {
  catppuccinLatteTheme,
  catppuccinMochaTheme,
  draculaTheme,
  everforestDarkTheme,
  githubDarkTheme,
  githubLightTheme,
  gruvboxDarkTheme,
  gruvboxLightTheme,
  kanagawaWaveTheme,
  oneDarkTheme,
  rosePineDawnTheme,
  rosePineTheme,
} from "./catalog.js";
import { highContrastTheme } from "./high-contrast.js";
import { nordTheme } from "./nord.js";
import { oledTheme } from "./oled.js";
import { rylowDarkTheme } from "./rylow-dark.js";
import { rylowLightTheme } from "./rylow-light.js";
import { rylowMonoTheme } from "./rylow-mono.js";
import { solarizedDarkTheme } from "./solarized-dark.js";
import { solarizedLightTheme } from "./solarized-light.js";
import { tokyoNightTheme } from "./tokyo-night.js";

export * from "./build.js";
export * from "./catalog.js";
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
  "catppuccin-mocha": catppuccinMochaTheme,
  catppuccin: catppuccinMochaTheme,
  mocha: catppuccinMochaTheme,
  "catppuccin-latte": catppuccinLatteTheme,
  latte: catppuccinLatteTheme,
  dracula: draculaTheme,
  "gruvbox-dark": gruvboxDarkTheme,
  gruvbox: gruvboxDarkTheme,
  "gruvbox-light": gruvboxLightTheme,
  "rose-pine": rosePineTheme,
  rosepine: rosePineTheme,
  "rose-pine-dawn": rosePineDawnTheme,
  "one-dark": oneDarkTheme,
  onedark: oneDarkTheme,
  "github-dark": githubDarkTheme,
  "github-light": githubLightTheme,
  "kanagawa-wave": kanagawaWaveTheme,
  kanagawa: kanagawaWaveTheme,
  "everforest-dark": everforestDarkTheme,
  everforest: everforestDarkTheme,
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

/**
 * Every built-in theme, dark ones first, then light ones, then the two special
 * themes (high contrast, mono). The order is the order the pickers show.
 */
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
    catppuccinMochaTheme,
    catppuccinLatteTheme,
    draculaTheme,
    gruvboxDarkTheme,
    gruvboxLightTheme,
    rosePineTheme,
    rosePineDawnTheme,
    oneDarkTheme,
    githubDarkTheme,
    githubLightTheme,
    kanagawaWaveTheme,
    everforestDarkTheme,
  ];
}
