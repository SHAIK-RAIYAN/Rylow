import type { Theme } from "../tokens.js";
import { ANSI16_BASE, ANSI256_DARK } from "./ansi16.js";
import { rylowDarkTheme } from "./rylow-dark.js";

/**
 * Pure black for OLED panels: #000000 background, near-black panels, borders
 * one step below the text, and bright text. Every text color keeps at least
 * 4.5:1 against both the black and the panel.
 */
export const oledTheme: Theme = {
  ...rylowDarkTheme,
  name: "oled",
  displayName: "OLED",
  version: 1,
  appearance: "dark",
  // 16 colors: ANSI black is the background, borders use the bright-black slot.
  ansi16: {
    ...ANSI16_BASE,
    border: { fg: "brightBlack" },
    "border.default": { fg: "brightBlack" },
  },
  // 256 colors: #000000 maps to index 16 (true black) and #7C7C7C to the 243 gray.
  ansi256: {
    ...ANSI256_DARK,
    "bg.elevated": { bg: "#121212" },
    "bg.selection": { bg: "#262626" },
    border: { fg: "#767676" },
    "border.default": { fg: "#767676" },
  },
  palette: {
    ...rylowDarkTheme.palette,
    ink: "#F2F2F2",
    dim: "#BDBDBD",
    subtle: "#8C8C8C",
    edge: "#7C7C7C",
    night: "#000000",
    panel: "#0A0A0A",
    violet: "#A98BFF",
  },
  tokens: {
    ...rylowDarkTheme.tokens,
    border: { fg: "$edge" },
    "border.default": { fg: "$edge" },
    "bg.elevated": { bg: "#141414" },
    "bg.selection": { bg: "#222222" },
    "prompt.chip": { fg: "$sky", bg: "#101820" },
  },
};
