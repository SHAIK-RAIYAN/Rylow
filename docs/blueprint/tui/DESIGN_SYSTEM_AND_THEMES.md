# Design System and Themes

**Purpose and scope.** This document specifies Rylow's visual language: semantic color tokens, the theme file schema, built-in themes, color-depth quantization, light/dark detection, the honest boundary between what Rylow paints and what the terminal owns, density, icons/borders with ASCII fallback, motion, statusline, keybindings, aliases and live switching.
Rendering mechanics are in [TUI_ARCHITECTURE.md](TUI_ARCHITECTURE.md). Detection details are in [TERMINAL_COMPATIBILITY_AND_ACCESSIBILITY.md](TERMINAL_COMPATIBILITY_AND_ACCESSIBILITY.md).

**Core rule.** Components reference **semantic tokens** (`tool.running`, `diff.add.bg`) and never raw colors. A theme maps tokens to colors. The engine resolves each color to the terminal's capability once per theme and capability change.

---

## 1. Facts and references

| Fact | Source (checked 2026-11-15) | Volatility |
|---|---|---|
| Windows Terminal (Preview 1.22) supports OSC 10/11/12 `?` queries for default fg/bg/cursor colors, OSC 4 `?` palette queries and OSC 17 selection color | https://devblogs.microsoft.com/commandline/windows-terminal-preview-1-22-release (extracted; covers a 2024 Preview, so stable status in Nov 2026 is UNVERIFIED) | Medium |
| `NO_COLOR` / `FORCE_COLOR` / `COLORTERM` conventions | https://no-color.org (UNVERIFIED in this research; widely used convention); `supports-color@11.0.0` MIT, Node ≥22 (npm registry) | Low |
| OSC 10/11 *set* and OSC 110/111 *reset* behavior across terminals | **UNVERIFIED** in this research. Treat as capability-gated and probe-based. | — |

---

## 2. Semantic tokens

Every token resolves to `{ fg?: Color; bg?: Color; bold?; italic?; underline?; dim?; inverse?; strikethrough? }`.

| Group | Tokens |
|---|---|
| Base | `text`, `text.muted`, `text.subtle`, `text.inverse`, `bg`, `bg.panel`, `bg.elevated`, `bg.selection`, `border`, `border.focus`, `accent`, `accent.secondary`, `link` |
| Status | `success`, `warning`, `error`, `info` |
| Roles | `role.user`, `role.assistant`, `role.reasoning`, `role.system`, `role.subagent` |
| Prompt/composer | `prompt.symbol`, `prompt.text`, `prompt.placeholder`, `prompt.cursor`, `prompt.chip` |
| Tools | `tool.queued`, `tool.running`, `tool.approval`, `tool.success`, `tool.error`, `tool.cancelled`, `tool.name`, `tool.args` |
| Risk | `risk.r0`, `risk.r1`, `risk.r2`, `risk.r3` |
| Diff | `diff.add`, `diff.add.bg`, `diff.add.word`, `diff.del`, `diff.del.bg`, `diff.del.word`, `diff.hunk`, `diff.lineNumber`, `diff.context` |
| Markdown | `md.heading1..3`, `md.bold`, `md.italic`, `md.code`, `md.codeBlock.bg`, `md.quote`, `md.listMarker`, `md.hr`, `md.tableBorder` |
| Syntax | `syntax.keyword`, `syntax.string`, `syntax.number`, `syntax.comment`, `syntax.function`, `syntax.type`, `syntax.variable`, `syntax.constant`, `syntax.operator`, `syntax.punctuation`, `syntax.tag`, `syntax.attribute`, `syntax.regexp`, `syntax.invalid` |
| Statusline | `status.bg`, `status.text`, `status.segment.model`, `status.segment.mode`, `status.segment.ctx.ok`, `status.segment.ctx.warn`, `status.segment.ctx.crit`, `status.segment.cost`, `status.segment.git` |
| Gauges | `gauge.fill`, `gauge.empty` |

**Shiki mapping.** Shiki TextMate scopes map to `syntax.*` through a fixed scope→token table in `@rylow/tui/src/syntax-map.ts`. Themes never ship TextMate theme JSON, so one theme file colors everything.

---

## 3. Theme file schema

Themes are JSON files validated by zod (`ThemeSchema` in `@rylow/protocol`). The JSON Schema is published as `theme.schema.json`.

```jsonc
{
  "$schema": "https://rylow.dev/schema/theme.v1.json",   // placeholder URL; owner to host (static, free)
  "name": "rylow-dark",                   // [a-z0-9-], unique
  "displayName": "Rylow Dark",
  "version": 1,
  "appearance": "dark",                   // "dark" | "light" — used for auto-selection
  "palette": {                            // named colors; referenced as "$name"
    "ink": "#E6E8EE", "dim": "#8B93A7", "night": "#0F1117", "panel": "#161925",
    "violet": "#9D7CFF", "teal": "#3CCFB4", "amber": "#F2B84B", "rose": "#FF6B81", "sky": "#5AB0FF"
  },
  "tokens": {
    "text": { "fg": "$ink" },
    "text.muted": { "fg": "$dim" },
    "bg": { "bg": "$night" },             // only painted if ui.paintBackground=true (see §5)
    "bg.panel": { "bg": "$panel" },
    "accent": { "fg": "$violet", "bold": true },
    "tool.running": { "fg": "$sky" },
    "tool.success": { "fg": "$teal" },
    "tool.error": { "fg": "$rose", "bold": true },
    "diff.add.bg": { "bg": "#12352C" },
    "diff.del.bg": { "bg": "#3A1820" }
    // … unspecified tokens inherit from the theme named in "extends", else from "rylow-dark"
  },
  "extends": null,
  "ansi16": {                             // optional explicit 16-color fallback per token (else computed)
    "accent": { "fg": "magenta" }, "tool.error": { "fg": "red" }
  }
}
```

Color values:
- `#RRGGBB`
- `"$paletteName"`
- ANSI names (`"red"`, `"brightBlue"`, … 16 names)
- `"ansi256:NNN"`
- `"default"` (the terminal's own fg/bg)
- `"none"`

Validation:
- Unknown tokens produce a warning, not a failure, for forward compatibility.
- Every theme must satisfy minimum contrast: **WCAG 4.5:1** for `text` on `bg` and **3:1** for status tokens on `bg`. These are checked at load and in CI for built-ins. A failure warns for user themes and errors for built-ins.

## 4. Built-in themes (original designs; no copied third-party palettes)

| Name | Appearance | Notes |
|---|---|---|
| `rylow-dark` | dark | Default dark; violet accent |
| `rylow-light` | light | Default light |
| `rylow-midnight` | dark | Low-saturation, OLED-friendly, fewer backgrounds |
| `rylow-dawn` | light | Warm paper tones |
| `rylow-contrast-dark` | dark | High contrast (≥7:1 text), no reliance on color alone |
| `rylow-contrast-light` | light | High contrast |
| `rylow-terminal` | auto | Uses **only** the 16 ANSI colors and `default` fg/bg, so it inherits the user's terminal palette exactly. Best for unusual terminals. |
| `rylow-mono` | auto | No color, using bold/dim/underline/inverse only (also used for `NO_COLOR`) |

Selection: `theme.name` (default `"auto"`). `auto` = `rylow-dark` or `rylow-light` from detected background (§6). `theme.dark` / `theme.light` override which theme `auto` picks for each appearance.

---

## 5. What Rylow paints vs what the terminal owns

| Layer | Owner | Can Rylow change it? |
|---|---|---|
| Window background, font family/size, ligatures, opacity/blur, cursor shape preferences, padding | **Terminal emulator settings** | No, except via the opt-in OSC escape below |
| Default fg/bg ("the terminal's colors") | Terminal | **Opt-in only**, via OSC 10/11 *set*, where supported |
| 16-color ANSI palette | Terminal | Not changed (OSC 4 set is out of scope) |
| Cells Rylow draws (text, panels, diffs, statusline, code blocks) | **Rylow** | Yes. Any token color at the detected depth. |

**`ui.paintBackground`** (default `false`):
- When `true`, Rylow paints `bg` behind every cell it draws in the live region and in overlays. Committed scrollback lines are painted too, but empty screen areas beyond Rylow's output, and the window margins, keep the terminal background.
- This works on any color-capable terminal and is the recommended way to get a "Rylow background".
- Its limitation is a visible seam where Rylow's output ends, so the default is off and the terminal background shows through.

**`ui.terminalBackground`** (default `"leave"`; values `"leave" | "set"`):
- `"set"` sends `OSC 11 ; <color> ST` (and OSC 10 for fg if `ui.terminalForeground` is set) at startup.
- Restore happens on every exit path with `OSC 111 ST` / `OSC 110 ST` (reset to the terminal's configured default).
- Gating rules:
  1. Only if the startup OSC 11 *query* returned a value. That proves the terminal speaks OSC 11. Additionally, Rylow saves the queried value and, if the terminal ignores OSC 111, restores by setting the saved value.
  2. Never under tmux/screen unless `ui.terminalBackground="set"` **and** passthrough is configured (UNVERIFIED behavior; documented as unsupported).
  3. Disabled when `NO_COLOR` is set or in plain mode.
  4. A crash handler restores the background synchronously.
  5. `rylow doctor --reset-terminal` prints `OSC 110/111`.
- Documented honestly: some terminals ignore OSC 11 set, some apply it to all tabs, and a hard kill (`kill -9`) cannot restore it.

## 6. Color depth detection and quantization

Depth is decided by the algorithm in [TERMINAL_COMPATIBILITY_AND_ACCESSIBILITY.md §2](TERMINAL_COMPATIBILITY_AND_ACCESSIBILITY.md). Override with `ui.colorDepth`: `"auto" | "truecolor" | "256" | "16" | "none"`.

Quantization (done once per theme load, cached per token):

| Target | Method |
|---|---|
| truecolor (24) | Emit `38;2;r;g;b` / `48;2;r;g;b` |
| 256 (8) | Nearest of the xterm 6×6×6 cube + 24 grays, by **CIEDE2000** distance in Lab (not RGB Euclidean). Prefer grays for low-chroma colors. |
| 16 (4) | Use the theme's explicit `ansi16` entry if present. Otherwise map by hue/lightness to one of 16 ANSI names. **Backgrounds are dropped** except `diff.*.bg`, `bg.selection` and `status.bg`, which use `inverse` or ANSI bg, because 16-color backgrounds look bad on unknown palettes. |
| none (0) | Use only attributes: bold (accent, errors), dim (muted), underline (links), inverse (selection, statusline). Diff uses `+`/`-` prefixes (always present anyway). |

**Light/dark auto-detection** (for `theme.name: "auto"`):
1. `theme.appearance` setting if not `"auto"`.
2. OSC 11 query reply (`rgb:RRRR/GGGG/BBBB`) → relative luminance > 0.5 means light. Under tmux, skip the query (the reply may be the outer terminal's or absent).
3. `COLORFGBG` env (e.g. `15;0`) → bg index 0–6 or 8 means dark.
4. Default **dark**.

## 7. Density, icons, borders, motion, statusline

**Density** (`ui.density`: `"comfortable" | "compact"`): compact removes blank lines between blocks, uses single-line tool cards, and drops box borders around user messages.

**Symbols** (`ui.symbols`: `"auto" | "unicode" | "nerdfont" | "ascii"`):

| Use | unicode | nerdfont (opt-in) | ascii |
|---|---|---|---|
| success / error | `✓` `✗` | `` `` | `[ok]` `[x]` |
| running spinner | `◐◓◑◒` | `` frames | `-\|/` (static `[~]` with reduced motion) |
| approval | `◆` | `` | `[?]` |
| branch | `⎇` | `` | `git:` |
| borders | `╭─╮│╰╯` (rounded) or `┌─┐` (`ui.borderStyle`: `"rounded" \| "square" \| "heavy" \| "none"`) | same | `+-+\|` |

`auto` → `ascii` if `ui.unicode` detection says `ascii` (e.g. `LANG`/`LC_ALL` not UTF-8 on POSIX, or a legacy Windows code page without UTF-8 output). Nerd Font glyphs are **never auto-enabled**, because font presence cannot be detected.

**Motion** (`ui.reducedMotion`: `"auto" | true | false`): `auto` is true when `CI`, plain mode, or screen-reader mode is active. Reduced motion disables spinners, animated gauges, and the streaming caret blink.

**Statusline** (`ui.statusline`):

```jsonc
"ui": {
  "statusline": {
    "enabled": true,
    "segments": ["model", "effort", "mode", "context", "cost", "git", "agents", "session"],
    "separator": " │ ",          // ascii fallback " | "
    "contextWarnAt": 0.6, "contextCritAt": 0.85
  }
}
```

Segment drop order under width pressure (first dropped first): `session`, `agents` (if 0), `git`, `effort`, `cost`, `mode`, `context`, `model` (never dropped; truncated instead).

Custom segment: `{ "type": "command", "command": "…", "intervalMs": 5000 }` is **not supported**, because it would run user shell commands on a timer. Deferred (open question).

## 8. Keybindings and aliases

`~/.rylow/settings.json` → `keybindings`:

```jsonc
"keybindings": {
  "kittyProtocol": "auto",        // "auto" | "on" | "off"
  "escTimeoutMs": 30,
  "preset": "default",            // "default" | "emacs" | "vim" (vim = normal/insert modes in composer)
  "bindings": {
    "composer.submit": ["enter"],
    "composer.newline": ["shift+enter", "alt+enter", "ctrl+j"],
    "app.palette": ["ctrl+p"],
    "app.cancel": ["escape"],
    "app.interrupt": ["ctrl+c"],
    "history.search": ["ctrl+r"],
    "tool.toggleExpand": ["ctrl+o"],
    "panel.plan": ["ctrl+t"],
    "app.redraw": ["ctrl+l"],
    "approval.approve": ["y"], "approval.approveSession": ["a"],
    "approval.approvePattern": ["p"], "approval.reject": ["n"], "approval.edit": ["e"]
  }
}
```

- Chords: `ctrl+x ctrl+e`.
- Bindings that are ambiguous on the active input protocol are warned about and disabled. For example, `ctrl+m` or `shift+enter` without kitty: the warning shows in `/doctor`, and fallback bindings remain.
- `escape` and `ctrl+c` cannot be unbound, so the user is never trapped.

**Aliases** (`aliases.*`): `"aliases": { "t": "/run_check test", "r": "/review", "fixlint": "Fix all lint errors and re-run lint" }`.
- An alias expands to a slash command or a prompt.
- Aliases cannot shadow built-in commands. `/alias` manages them interactively.

## 9. Precedence, live switching, import/export

Precedence follows the global config order in [product/SETTINGS.md](../product/SETTINGS.md): flags (`--theme`) > env (`RYLOW_THEME`) > session > project local > project > user > defaults. Project-level `theme.*` is **ignored by default** (`theme.allowProjectTheme=false`), because a repository should not restyle a user's tool. Accessibility themes always win over project themes.

- **Live switching:** `/theme` previews on hover. Enter persists to the chosen layer (session by default, `--save` writes user). The engine re-resolves tokens and invalidates component line caches, and the next frame redraws the live region. Committed scrollback keeps old colors (terminal limitation).
- **Import:** `rylow theme import <file|url>` validates, copies to `~/.rylow/themes/`, and refuses names that collide with built-ins. URL import uses `web_fetch`-style limits (≤ 64 KB, JSON only) and requires confirmation.
- **Export:** `rylow theme export <name> [--out file]` writes the fully resolved theme (including inherited tokens).
- **Preview:** `rylow theme preview <name>` prints a sample transcript at the detected depth.

## 10. Failure modes and security

- **Malicious theme files:** the schema only allows color strings and booleans, with no ESC characters. Strings are checked against `^#[0-9a-fA-F]{6}$|^\$[a-z0-9-]+$|^ansi256:\d{1,3}$|^[a-zA-Z]+$`, and `displayName` is sanitized of control chars.
- **Unreadable theme** (contrast too low): a warning in `/doctor` plus a suggestion to use the `rylow-contrast-*` themes.
- **OSC 11 set not restored after a hard kill:** documented, plus `doctor --reset-terminal`.

## 11. Dependencies and licensing

No extra runtime dependencies beyond `shiki` (MIT) for highlighting. Color math (CIEDE2000, quantization) is implemented in-house (~150 LOC, unit-tested). `supports-color` (MIT) is optional. Rylow implements its own detection (compatibility doc §2) so it can include probe results.

## 12. Acceptance criteria and tests

- All built-in themes pass contrast checks (CI test) at truecolor and at 256 after quantization.
- Golden frames of a fixture session per built-in theme at depths 24/8/4/0.
- The quantizer unit test maps known colors to expected 256/16 indices.
- OSC 11 parse tests cover `rgb:ffff/ffff/ffff`, `rgb:ff/ff/ff`, `rgba:…` and malformed replies.
- Teardown test: when `ui.terminalBackground="set"`, the exit byte stream contains `ESC]111` (and `ESC]110` if fg was set).
- Invalid theme JSON reports path-precise zod errors and falls back to the default theme.

## 13. Open questions

1. Is OSC 11 *set* supported in stable Windows Terminal, iTerm2 and GNOME Terminal (VTE)? (UNVERIFIED; M0 spike S1 addendum: manual matrix.)
2. Should a user-defined statusline `command` segment be allowed behind `R2` approval? (Deferred.)
3. Should themes be distributable via the skills index repo (same curated-index mechanism)? (Proposed for M5.)
