# Workstream C: Terminal UI, Design System and Cross-Platform Behavior

**Scope.** Compares OpenTUI, Ink, Ratatui, pi-tui and other JS options. Covers rendering, keyboard and paste, color and background control, Windows console behavior, and how each option is packaged for npx and bunx.

**Method.** Findings come from the pass-1 angle "TUI framework benchmarks and terminal capabilities", part of the pass-2 angle "TUI libraries, terminal capabilities and npm distribution", and direct npm registry checks. **No rendering benchmark was run.** The TUI comparison is reasoned from verified packaging and architecture facts. Spike S1 (TECH_STACK_DECISION §3) is the benchmark that decides it.

**Legend.** ✅ verified (3-vote) · 📄 extracted from a primary source, not adversarially verified · 🔎 checked directly in the npm registry · 🧠 background knowledge, needs checking · ❌ refuted.

---

## 1. Library comparison

| Library | Model | Runtime / packaging | Notable facts | Evidence |
|---|---|---|---|---|
| **pi-tui** (`@earendil-works/pi-tui` 1.5.2, MIT) | Imperative components with a `render()` method; differential line rendering; inline in the main screen | Pure TypeScript; Node ≥ 22.19.0; deps `marked`, `marked-cjk-friendly`, `get-east-asian-width`; no native modules | Diffs first to last changed line; full redraw on width change or a change above the viewport; **every update wrapped in DEC 2026** (`CSI ?2026h … CSI ?2026l`); kitty keyboard via `matchesKey()`; bracketed paste (paste over 10 lines becomes a placeholder); kitty graphics with text fallback; `@xterm/headless` used for tests | ✅ rendering and sync · 📄 · 🔎 |
| **Ink 8** (`ink` 8.0.0, MIT) | React reconciler | Node ≥ 22; peer `react >= 19.3` | v7: Node 22 and React 19.2; kitty keyboard queried in auto mode (no allowlist); renders into the **alternate screen buffer**; `usePaste` turns on bracketed paste; Windows fix for stale frames when output exactly fills the screen; `suspendTerminal()`. v8: opt-in `incrementalRendering` now skips unchanged line prefixes and writes only the changed part | 📄 C4 · 🔎 |
| **OpenTUI** (`@opentui/core` 0.9.0, MIT) | Zig native core; TS directly or React/Solid renderers; flexbox layout; built-in select, input and scrollbox | **engines node ≥ 26.4.0, bun ≥ 1.3.14**; **8 platform optionalDependencies** | Used in production by OpenCode (pins 0.8.4). Developing it needs Bun 1.4.1 and Zig 0.17.1. A dated blog reported failures in macOS Terminal (pre-26) and GNOME Terminal and no scrollbar; re-check | ✅ · 🔎 · 📄 (B) |
| **Ratatui** (Rust) | Immediate-mode | Native binary per platform | Used by Codex CLI (🧠) | 🧠 |
| neo-blessed / unblessed / others | – | – | Not researched | 🧠 |

**Secondary evidence (blog, labeled):**
- Claude Code fixed TUI flicker in v2.0.72 by rewriting its renderer and keeping React only for the component model. That suggests Ink's stock renderer struggled with long-running agent UIs, though Ink has improved since.
- Alternate-screen TUIs break native selection, scrolling and search. Gemini CLI rolled back an alt-screen TUI within about a week.
- Codex CLI stays in the primary buffer.
- Pi is named as the reference differential renderer.

## 2. Terminal capability facts

| Topic | Fact | Evidence |
|---|---|---|
| Kitty keyboard detection | Send `CSI ? u` then a DA1 request. If only the DA1 reply arrives, the protocol is unsupported. Enable with `CSI > 1 u` (flags: 1 disambiguate, 2 event types, 4 alternate keys, 8 all keys as escapes, 16 associated text). Pop with `CSI < u` on **every** exit path. Main and alternate screens keep **separate stacks**: push after entering the alt screen, pop before leaving it. Use a read timeout (SSH). tmux or screen may answer for the outer terminal. | ✅ C3 |
| Why it matters | Legacy encoding is ambiguous: Esc = 0x1b (the escape prefix), Ctrl+I = Tab, Ctrl+M = Enter. Shift+Enter and Ctrl+Enter are only reliable with the protocol. | 📄 C3 |
| Implementers | alacritty, foot, ghostty, iTerm2, Windows Terminal, rio, WezTerm, Warp, xterm.js and others (list changes) | 📄 C3 |
| Windows Terminal 1.22 | Supports **OSC 10/11/12 `?` queries** (foreground, background, cursor), OSC 4 `?` palette and OSC 17 `?` selection. Grapheme-aware measurement plus a wcswidth compatibility mode. New ConPTY: responses over 4 KB no longer corrupted; VT reports get priority; better resize and reflow. Sixel. The notes do **not** mention OSC 8, kitty keyboard, DEC 2026 or bracketed paste (but the kitty spec lists Windows Terminal). This post is about a 2024 Preview. | 📄 C5 |
| Unicode width | `Intl.Segmenter` is available (V8 13.6, Node 24.22) for grapheme clusters; `string-width` 9.0.0 (Node ≥ 22); `get-east-asian-width` used by pi-tui | 🔎 / local check |
| Color depth | `NO_COLOR`, `FORCE_COLOR`, `COLORTERM=truecolor`, `TERM` heuristics; `supports-color` 11.0.0 (Node ≥ 22) | 🧠 (convention) / 🔎 version |

## 3. Background color: what a TUI can and can't do

- Rylow **can always** paint cell backgrounds for the regions it draws (panels, code blocks, status line), using SGR background colors at the detected color depth. This works in every color-capable terminal, but only in cells Rylow writes.
- Rylow **can sometimes** *query* the terminal's default fg/bg (OSC 10/11 `?`) to choose a light or dark theme automatically. Windows Terminal ≥ 1.22 supports this; many other terminals do too (🧠). The query needs a timeout and a fallback (`COLORFGBG`, then the user setting).
- Rylow **can optionally** *set* the terminal's default background or foreground with OSC 11/10 and reset with OSC 111/110 on exit. This is **off by default**, capability-gated and opt-in (`ui.terminalBackground: "set"`). It may persist after a crash in some terminals, and some multiplexers ignore or block it. Rylow restores it on every exit path it can catch and documents how to recover (`printf '\e]111\a'`).
- Rylow **cannot** change the terminal's font, window opacity or real palette in a portable way. Those belong to the terminal emulator's settings, and Rylow's docs say so.

## 4. Decision inputs → TECH_STACK_DECISION

1. Zero-native-dependency `npx -y` on Node 22/24 rules out OpenTUI today (✅ engines and optionalDependencies).
2. Scrollback preservation and the inline-first principle favor pi-tui's model over Ink 7/8's alt-screen default.
3. Ink 8 is a credible fallback: React component model, incremental rendering improved, kitty auto-detect, `usePaste`.
4. A single `Renderer` interface keeps the choice reversible.

## 5. Recommendations
- **Adopt:**
  - Inline main-screen rendering.
  - DEC 2026 synchronized output.
  - Kitty keyboard probing with timeout and legacy fallback.
  - Bracketed paste with large-paste placeholders.
  - OSC 11 query for auto light/dark.
  - Overlays (pickers, diff viewer) drawn inline, or in an *optional* alt-screen full-view toggled by the user.
- **Avoid:**
  - Assuming kitty keyboard support or truecolor.
  - Changing the terminal background by default.
  - Native TUI binaries in the default install path.
- **Improve:**
  - Ship an ASCII/no-symbol mode, reduced motion, and a high-contrast theme.
  - Make `rylow doctor` print the detected capabilities.

## Refuted claims
None in this workstream.

## Gaps
- No rendering benchmark has been run (spike S1).
- No verified data on conhost (legacy console) VT behavior, OSC 8 support matrix, Bun's TTY handling on Windows, tmux passthrough, or Ratatui specifics.
- Ink's current default for the alternate screen in v8 needs confirmation.
