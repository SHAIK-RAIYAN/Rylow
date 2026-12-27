# Color policy (reference)

## Precedence

Decide user intent before capability. First match wins:

1. Explicit choice: `--plain`, a color depth override, `ui.ascii`.
2. `NO_COLOR` set and non-empty: no color. Bold, underline, inverse and layout
   stay (the rule is about color, not styling).
3. `FORCE_COLOR`: `0` or `false` turns color off; any other value is a floor
   (1 is 16 colors, 2 is 256, 3 is truecolor) and never lowers a better
   detected depth.
4. Not a TTY: no color.
5. `TERM=dumb`: no color.
6. Detected depth: `COLORTERM=truecolor|24bit`, `WT_SESSION`, known
   `TERM_PROGRAM`, `TERM` containing `256color`, otherwise 16 colors.

Rylow code: `resolveColorDepth` in `packages/tui/src/caps/detect.ts`.

## Tiers

- None: meaning survives in words, glyphs, bold, underline.
- 16 ANSI: the user's own palette decides the shades, so contrast is theirs.
  Name ANSI slots for important tokens instead of quantizing hex. Secondary
  text uses a slot (dark themes: white, light themes: bright black) rather
  than SGR dim, which many terminals ignore. Do not use bright black as text
  on dark themes either: it equals the background in some palettes (Solarized
  Dark).
- 256: the 6x6x6 cube plus a gray ramp; near-gray tints collapse to one step,
  so a theme names explicit cube colors for diff row backgrounds.
- Truecolor: only on a signal (`COLORTERM`, known terminal) or a probe.

## Tokens

- Components say what a thing is (`tool.running`, `diff.add.bg`,
  `text.muted`), never which color. Themes map tokens to colors and keep an
  `ansi16` and `ansi256` override for tokens that quantize badly.
- Every text token needs at least 4.5:1 against the theme background and panel
  (WCAG AA). The repo test `theme-contrast.test.ts` checks every built-in
  theme; run it after any palette change.
- The OLED theme uses a pure `#000000` background, near-black panels and
  borders one step below the text.
- `auto` follows the terminal: the environment guess (`COLORFGBG`) paints the
  first frame; the probe's OSC 11 answer swaps to the matching light or dark
  theme with one repaint.

## Meaning without color

- At most one color cue plus one non-color cue per state. A word or a glyph
  carries the meaning; color adds emphasis.
- About 8 percent of men have a red-green deficiency: pair blue with orange
  or red, and give diffs `+` and `-` prefixes.
- Italics and blink are unreliable; do not depend on them.

## Hue conventions

Green for success and additions, red for errors and deletions, yellow for
warnings and modifications, cyan or blue for information, paths and links,
magenta for the assistant or special states, gray for secondary text.

## Sources

- NO_COLOR: https://no-color.org
- Command Line Interface Guidelines (color section): https://clig.dev
- WCAG 2.2 contrast minimum (1.4.3): https://www.w3.org/TR/WCAG22/#contrast-minimum
- GitHub CLI accessibility work (16-color palette so users keep control):
  https://github.blog/engineering/user-experience/building-a-more-accessible-github-cli/
- Heroku CLI color notes: https://raw.githubusercontent.com/heroku/heroku-cli-util/HEAD/docs/COLORS.md
- Studied for ideas, not copied: gfargo and hyperb1iss tui-design skills
  (https://www.skills.sh/gfargo/skills/tui-design,
  https://www.skills.sh/hyperb1iss/hyperskills/tui-design)
