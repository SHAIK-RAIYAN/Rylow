// The Rylow themes shown on the site (packages/tui/src/theme/themes). bg/fg are each scheme's
// own values; the frames in frames/themes.json were captured from the CLI in these themes.
export const SHOWN_THEMES = [
  { id: "catppuccin-mocha", name: "Catppuccin Mocha", bg: "#1e1e2e", fg: "#cdd6f4", accent: "#cba6f7" },
  { id: "tokyo-night", name: "Tokyo Night", bg: "#1a1b26", fg: "#c0caf5", accent: "#bb9af7" },
  { id: "gruvbox-dark", name: "Gruvbox Dark", bg: "#282828", fg: "#ebdbb2", accent: "#d3869b" },
  { id: "nord", name: "Nord", bg: "#2e3440", fg: "#eceff4", accent: "#88c0d0" },
  { id: "dracula", name: "Dracula", bg: "#282a36", fg: "#f8f8f2", accent: "#bd93f9" },
  { id: "rose-pine", name: "Rosé Pine", bg: "#191724", fg: "#e0def4", accent: "#c4a7e7" },
  { id: "kanagawa-wave", name: "Kanagawa Wave", bg: "#1f1f28", fg: "#dcd7ba", accent: "#957fb8" },
  { id: "one-dark", name: "One Dark", bg: "#282c34", fg: "#abb2bf", accent: "#c678dd" },
  { id: "github-light", name: "GitHub Light", bg: "#ffffff", fg: "#1f2328", accent: "#8250df" },
  { id: "catppuccin-latte", name: "Catppuccin Latte", bg: "#eff1f5", fg: "#4c4f69", accent: "#8839ef" },
  { id: "solarized-light", name: "Solarized Light", bg: "#fdf6e3", fg: "#2b3a40", accent: "#6c71c4" },
  { id: "rose-pine-dawn", name: "Rosé Pine Dawn", bg: "#faf4ed", fg: "#464261", accent: "#907aa9" },
] as const;

export type ShownThemeId = (typeof SHOWN_THEMES)[number]["id"];
