# Themes

Rylow ships 21 built-in themes. Pick one with `/theme` (a list grouped as Dark and Light, with a color swatch per theme; the screen changes as you move and Esc puts it back) or in `/settings` under Look. `auto` follows your terminal: it asks the terminal for its background and picks the dark or light Rylow theme.

A theme colors everything: text, borders, diffs, code, the status line, the spinner and the big RYLOW wordmark at the top of the session (a gradient from the theme's accent to its second accent).

## Backgrounds

When you pick a theme by name (anything but `auto`), the theme's own background fills the whole screen in fullscreen mode, so a light theme looks light even on a dark terminal. The terminal is put back when Rylow exits. Inline mode (`ui.screen: "inline"`) and plain output keep your terminal's background.

`ui.paintBackground` controls this:

| Value | Meaning |
| --- | --- |
| `auto` (default) | Paint the theme background in fullscreen when the theme is not `auto`. |
| `on` | Paint in fullscreen, also for `auto`. |
| `off` | Never paint; the terminal background shows through. |

`ui.terminalBackground` (`off`, `set`, `force`) is separate and stays opt-in: `set` also changes the terminal's own default background (OSC 11) while Rylow runs and restores it on exit.

## The wordmark

`ui.banner` is `big` (default) or `compact`. The big wordmark is 4 rows of block letters above the welcome box; it needs about 50 columns and falls back to a one-line `✻ Rylow` below that. With `NO_COLOR` it is plain, with ASCII-only terminals it is drawn with `#`. With `ui.motion: "full"` on a truecolor terminal it is revealed left to right once (300 ms); in every other motion mode it just appears.

## The themes

| Theme | Appearance | Source |
| --- | --- | --- |
| `dark` (`rylow-dark`) | dark | Rylow |
| `light` (`rylow-light`) | light | Rylow |
| `oled` | dark | Rylow (pure black) |
| `high-contrast` (`safe`) | dark | Rylow (color-blind safe) |
| `mono` | none | Rylow (no colors, bold/underline only) |
| `tokyo-night` | dark | Tokyo Night (Night) |
| `nord` | dark | Nord |
| `solarized-dark` | dark | Solarized |
| `solarized-light` | light | Solarized |
| `catppuccin-mocha` | dark | Catppuccin |
| `catppuccin-latte` | light | Catppuccin |
| `dracula` | dark | Dracula |
| `gruvbox-dark` | dark | Gruvbox |
| `gruvbox-light` | light | Gruvbox |
| `rose-pine` | dark | Rosé Pine |
| `rose-pine-dawn` | light | Rosé Pine |
| `one-dark` | dark | One Dark |
| `github-dark` | dark | GitHub (Primer) |
| `github-light` | light | GitHub (Primer) |
| `kanagawa-wave` | dark | Kanagawa |
| `everforest-dark` | dark | Everforest |

Shorter names work too: `catppuccin`, `mocha`, `latte`, `gruvbox`, `rosepine`, `onedark`, `kanagawa`, `everforest`.

Your own themes live in `~/.rylow/themes/*.json` (see `guide/CONFIG.md`).

### How the colors were mapped

The ported themes use each project's published hex values: the background and surface colors, the text color, the brand color (accent), the red, green, yellow, blue, magenta, cyan and orange of the scheme, and its comment color. Rylow's roles come from those: success is the green, error the red, keywords the magenta, functions the blue, and so on. Diff rows are the scheme's green and red mixed into its background.

Every text color must read at WCAG AA (4.5:1) on the theme's background, panel and on a plain black or white terminal, and after quantization to 256 colors. Published colors that already do are used as they are; the ones that do not (comments, borders and secondary text in most schemes, saturated colors on light backgrounds) are moved toward white or black by the smallest amount that makes them read. So a Rylow theme is faithful to the scheme's hues, not a byte-for-byte copy. At 16 colors every theme uses your terminal's own ANSI palette instead.

## Credits

Color values are facts published by each project; they are used here under the projects' licenses (all permissive). No code was copied.

| Scheme | Source of the values | License |
| --- | --- | --- |
| Catppuccin (Mocha, Latte) | <https://github.com/catppuccin/palette> (`palette.json`) | MIT |
| Dracula | <https://github.com/dracula/dracula-theme> | MIT |
| Gruvbox (dark, light) | <https://github.com/morhetz/gruvbox> (`colors/gruvbox.vim`) | MIT/X11 (README) |
| Rosé Pine (main, dawn) | <https://github.com/rose-pine/rose-pine-palette> (`palette.json`), <https://github.com/rose-pine/neovim> (`palette.lua`) | MIT |
| One Dark | <https://github.com/atom/one-dark-syntax> (`styles/colors.less`) | MIT |
| GitHub (dark, light) | <https://github.com/primer/primitives> (`base/color/dark`, `base/color/light`), <https://github.com/primer/github-vscode-theme> | MIT |
| Kanagawa (wave) | <https://github.com/rebelot/kanagawa.nvim> (`lua/kanagawa/colors.lua`) | MIT |
| Everforest (dark, medium) | <https://github.com/sainnhe/everforest> (`autoload/everforest.vim`) | MIT |
| Tokyo Night | <https://github.com/enkia/tokyo-night-vscode-theme> | MIT |
| Nord | <https://github.com/nordtheme/nord> | MIT |
| Solarized | <https://github.com/altercation/solarized> | MIT |

Research notes. Ghostty ships the iTerm2-Color-Schemes collection (<https://ghostty.org/docs/features/theme>, <https://github.com/mbadolato/iTerm2-Color-Schemes>), and the schemes above are the popular picks there. The collection's own license file is a per-theme index (GitHub reports no single license), so Rylow takes the values from each scheme's own project instead. Considered but not included: Ayu, Night Owl, Monokai (the Monokai palette has no clear open license), Tokyo Night Storm and Day, and the other Catppuccin and Rosé Pine variants. They can be added the same way (`packages/tui/src/theme/themes/catalog.ts`).
