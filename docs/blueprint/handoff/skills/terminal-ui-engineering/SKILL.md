---
name: terminal-ui-engineering
description: Implement Rylow's terminal UI (packages/tui) — renderer adapter, differential inline rendering with synchronized output, components (messages, tool cards, diff, approval, pickers, statusline), theme tokens with color-depth downsampling, terminal capability detection (color depth, kitty keyboard, OSC 10/11, bracketed paste) and golden-frame tests. Use for any visual or input-handling change.
license: Apache-2.0
metadata:
  project: rylow
  blueprint-version: "2026-11-15"
---

# Terminal UI engineering (Rylow)

## When to activate
- Any task in `packages/tui/**`, or slash-command UIs in `packages/cli/src/interactive/**`.
- Theme, color, keybinding, accessibility or terminal-compatibility work.

## Read first
1. `docs/blueprint/tui/TUI_ARCHITECTURE.md` (renderer interface, render loop)
2. `docs/blueprint/tui/DESIGN_SYSTEM_AND_THEMES.md` (tokens, built-in themes, user overrides)
3. `docs/blueprint/tui/TERMINAL_COMPATIBILITY_AND_ACCESSIBILITY.md` (fallbacks, ASCII mode, reduced motion)
4. `docs/blueprint/TECH_STACK_DECISION.md` §3 (spike S1 and its outcome in `DECISIONS.md`)
5. `docs/blueprint/quality/TEST_STRATEGY.md` §7 (golden frames)

## Workflow
1. Components consume **events and view-models** only. `@rylow/tui` must never import `@rylow/core`.
2. Use **semantic theme tokens** (e.g. `tool.running`, `diff.add.bg`), never raw colors in components. Downsample from truecolor to 256 to 16 to none, based on detected capability.
3. Render loop: coalesce state changes at ≤ 60 fps and redraw only the lines that changed. Wrap every frame in `CSI ?2026h … CSI ?2026l` when supported. Inline mode keeps scrollback, so never enter the alternate screen there.
4. Input:
   - Detect the kitty keyboard protocol by sending `CSI ? u` followed by a DA1 query, with a timeout (≈ 200 ms; longer over SSH).
   - Push with `CSI > 1 u` and pop with `CSI < u` on **every** exit path.
   - Enable bracketed paste (`CSI ?2004h`).
   - Fall back to legacy key decoding.
   - Source: https://sw.kovidgoyal.net/kitty/keyboard-protocol/ (checked 2026-11-15).
5. Background: Rylow paints its **own** panels with theme background colors, and that works everywhere colors work. Changing the terminal's real background via OSC 11 is **opt-in** (`ui.terminalBackground: "set"`). It must be restored with OSC 111 on exit and is never on by default. Query OSC 11 only to choose a light or dark theme automatically.
6. Measure widths by grapheme (`Intl.Segmenter` + `string-width`). Test with emoji ZWJ sequences, CJK and combining marks.
7. Sanitize untrusted text before rendering. Strip or escape C0/C1 controls, CSI, OSC (especially OSC 52 clipboard and OSC 8 with non-http(s) URLs) and DCS from tool output, file contents and model output.
8. Add or update golden frames for 80×24, 120×40 and 40×20 in all 4 color modes, plus ASCII mode. Review the golden diffs.

## Constraints
- No native dependencies in the TUI.
- Performance: p95 frame ≤ 16 ms, keypress echo ≤ 16 ms, idle CPU ≈ 0 (no busy timers; spinners stop when nothing is running; reduced-motion disables animation).
- Accessibility: plain mode (`--plain` or `ui.renderer: "plain"`) is linear text with no box drawing and status announced in words. `--ascii` replaces all symbols.

## Definition of done
- Golden tests pass and the diffs were reviewed. The `render` bench is within budget, unless the change is purely visual.
- Manual check in at least Windows Terminal plus one POSIX terminal. Record it in `docs/qa/terminal-matrix.md` if the change is relevant.
- The terminal is restored correctly after normal exit, Ctrl+C and a thrown error (a test exists).
