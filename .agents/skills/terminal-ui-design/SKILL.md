---
name: terminal-ui-design
description: Use when designing, changing or reviewing Rylow's terminal UI at the design level: layout and hierarchy, colors and themes, keybindings, streaming output, markdown/diff/code rendering, spinners, plain and accessible modes, resize, and terminal compatibility. Complements terminal-ui-engineering (which covers the renderer code). Not for web UI.
license: AGPL-3.0-only
metadata:
  project: rylow
  scope: packages/tui, packages/cli/src/interactive
---

# Terminal UI design (Rylow)

Design rules and review checklists for a coding-agent TUI. The implementation
details of the renderer live in `terminal-ui-engineering`; this skill decides
what the screen should look like and which contracts it must keep. Deep
material is in `references/` and is read on demand.

## Product shape

- A coding agent is a long conversation with a live region (streaming answer,
  tool rows, approval card, composer, status line). Everything else is
  history.
- Rylow defaults to fullscreen (alternate screen, own scrollback, mouse
  wheel) and prints the transcript to normal scrollback on exit.
  `ui.screen: "inline"` or `--no-alt-screen` draws in the terminal's own
  scrollback instead. Inline is chosen automatically for screen readers and
  tmux control mode.
- Overlay views (pager, diff review) must work in both screen modes: they are
  overlays, never a different program.
- Print something within 100 ms of start. Nothing may block the first paint
  (the capability probe runs after it and only upgrades).
- Quiet by default: one status line, one working row, borders only on the
  composer and on dialogs. Fewer words beat more words.

## Hard contracts

1. Width contract: every rendered row is at most `cols - 1` cells wide.
   Measure by grapheme cluster and East Asian width, never by string length.
   Truncate only at cluster boundaries and reserve a cell for the ellipsis.
2. Never write to the screen outside the render pipeline (no stray logs).
3. Color policy precedence (first match wins): explicit flag or setting
   (`--plain`, `ui.ascii`, a color depth override) > `NO_COLOR` (non-empty) >
   `FORCE_COLOR` > not a TTY > `TERM=dumb` > detected depth (truecolor, 256,
   16, none). `NO_COLOR` removes color only; bold, underline and layout stay.
4. Semantic tokens only. No color literal outside `packages/tui/src/theme`.
   Every theme gives each text token 4.5:1 against its own background and
   panel (`theme-contrast.test.ts` enforces it).
5. 16-color terminals: secondary text names a color slot, never SGR dim alone
   (many terminals ignore dim). Dark themes use ANSI white, light themes
   bright black.
6. Never color alone: each state carries a word or a glyph as well. Diffs
   carry `+` and `-`. Prefer blue with orange (or blue with red) over red
   with green for pairs that matter.
7. Keys: one owner parses input. Printable keys belong to the composer; no
   global single-letter shortcuts while a text field has focus. Esc never
   quits. Ctrl+C cancels the running turn first and quits only when idle
   (a second press within about 2 s when work would be lost).
8. Paste is text, never keystrokes: bracketed paste when available, and a
   multi-line paste never submits. Large pastes collapse to a chip that keeps
   the content.
9. Plain mode (`--plain`, screen reader, not a TTY, `TERM=dumb`) is linear:
   append-only, no cursor movement, no spinner frames, labelled lines
   (`error:`), numbered choices, a final status line.
10. Untrusted text (model, tools, files) is sanitized before it reaches the
    terminal: no C0/C1 controls, CSI, OSC or DCS get through.
11. Every exit path restores the terminal: raw mode, cursor, bracketed paste,
    focus and mouse reporting, keyboard protocol, alternate screen.
12. Motion is optional: reduced motion shows a static glyph. No timers while
    idle.

## Workflow

1. Classify the change: new row or block, new dialog, new key, new theme
   token, or a rendering change. Read the nearest existing component first.
2. Sketch the screen as plain text at 120, 80, 60 and 40 columns, and at
   24 rows. Decide what folds, truncates or wraps at each width. Below the
   minimum, show "terminal too small, need WxH" and keep quit working.
3. List the states: initial, loading, streaming, empty, partial, success,
   error, interrupted, disconnected, too small. Each says what happened and
   the next action, in plain words.
4. Pick tokens (reuse before adding) and the non-color cue for each state.
5. Implement with pure view functions from view-model to rows.
6. Verify: unit tests for the pure parts, golden frames at pinned sizes and
   color depths (view every golden diff before accepting it), a width check
   that no row exceeds the limit at 120/80/60/40, NO_COLOR and 16-color
   renders, plain mode output.
7. For input changes, test split chunks (a sequence cut across reads), a lone
   Esc, paste containing escape bytes, and Windows sequences.

## Clutter audit (run on every screen)

- Border nesting depth is at most 1.
- At most one color cue and one non-color cue per state.
- No always-on markers: mark the exception (selected, failed), not the rule.
- Chrome rows versus content rows: if chrome is above a third of the
  viewport at 24 rows, cut it.
- Removal test: delete the element; if nobody notices, keep it deleted.
- Hint rule: a key hint appears in one place only. Do not repeat "esc to
  interrupt" in the status line and the working row.

## Review checklist, ordered by user harm

1. Terminal left broken after exit, crash or suspend.
2. Typing lost or garbled: replies or paste leaking into the composer,
   split sequences, Esc latency.
3. Blocking work before first paint, or a frame that can exceed 16 ms.
4. A row wider than the terminal (corrupts the diff), wrong widths for CJK
   or emoji.
5. Unreadable output: NO_COLOR, 16-color, light background, low contrast.
6. Plain and screen-reader mode regressions.
7. Wrong or missing state (empty, error, interrupted, too small).
8. Consistency: tokens, glyph vocabulary, copy tone, hint placement.

## Anti-patterns

- Color or hex literals in components; styling by string concatenation.
- Spinners, cursor movement or box drawing on a non-TTY.
- Logs or debug prints into the live region.
- Border inside border; banners and ASCII art; decorative panels.
- Always-on row markers; icons that repeat the word next to them.
- Trusting `COLORTERM` over SSH or sudo; assuming kitty keyboard, 2026
  sync output or OSC 8 without a signal (env or probe).
- Re-probing the terminal later; waiting on a probe before painting.
- Truncating errors. Errors wrap and carry a next step.
- Global `q`, `j`, `k` shortcuts while a text field is focused.
- Dimming as the only sign of modality or of secondary text.

## Repo map

- Themes and tokens: `packages/tui/src/theme/` (built-ins in `themes/`,
  16-color maps in `themes/ansi16.ts`, contrast test in
  `packages/tui/test/theme-contrast.test.ts`).
- Capabilities and probe: `packages/tui/src/caps/` (`detect.ts` env guess,
  `probe.ts` batched query, `screen.ts` fullscreen or inline).
- Renderer and input: `packages/tui/src/renderer/`.
- Settings: `ui.*` in `packages/protocol/src/settings.ts`, documented in
  `guide/CONFIG.md` (regenerate with `npm run gen:guide`).
- Tests: `npx vitest run packages/tui --no-file-parallelism`.

## References

- `references/terminal-protocols.md`: probe, sync output, paste, keyboard,
  focus, OSC, tmux, SSH, Windows.
- `references/color-policy.md`: precedence, tiers, tokens, accessibility.
- `references/layout-and-states.md`: breakpoints, spacing, states, copy.
- `references/testing-and-review.md`: golden matrix, fixtures, PTY smoke.
