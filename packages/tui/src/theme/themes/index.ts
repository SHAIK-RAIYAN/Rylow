import type { Theme } from "../tokens.js";
import { rylowDarkTheme } from "./rylow-dark.js";
import { rylowLightTheme } from "./rylow-light.js";
import { rylowMonoTheme } from "./rylow-mono.js";

export * from "./rylow-dark.js";
export * from "./rylow-light.js";
export * from "./rylow-mono.js";

const BUILT_IN_THEMES: Record<string, Theme> = {
  "rylow-dark": rylowDarkTheme,
  "rylow-light": rylowLightTheme,
  "rylow-mono": rylowMonoTheme,
  dark: rylowDarkTheme,
  light: rylowLightTheme,
  mono: rylowMonoTheme,
};

export function getTheme(name = "rylow-dark"): Theme {
  const norm = name.toLowerCase().trim();
  return BUILT_IN_THEMES[norm] ?? rylowDarkTheme;
}

export function listThemes(): Theme[] {
  return [rylowDarkTheme, rylowLightTheme, rylowMonoTheme];
}
