# Testing and review (reference)

## Test pyramid for terminal UI

1. Pure tests: view-model to rows, width helpers, key decoding, color
   resolution, theme contrast. Fast, no terminal needed.
2. Golden frames: render fixed scenarios at pinned sizes (120x40, 80x24,
   60x20, 40x20) and color depths (truecolor, 256, 16, none, ASCII). Read
   every diff by eye before accepting it; a golden change is a design change.
3. Virtual terminal tests: drive the renderer with scripted input in an
   emulator and check the screen (resize during streaming, scroll while
   streaming, overlays).
4. Scripted-reply tests for protocols: feed the decoder and the probe parser
   byte streams, including a stream cut at every byte, late replies, no reply,
   and typing mixed with replies.
5. One or two real-terminal smoke runs per release (a PTY or by hand):
   terminal state restored after exit, Ctrl+C, a crash; paste with a wide
   glyph; resize. Headless emulators are not real terminals.

## Width check

For every fixture and width, assert that no rendered row is wider than the
terminal minus one cell, measured by grapheme width. Include CJK, combining
marks, emoji with joiners, and ambiguous-width glyphs.

## Input fixtures

- A sequence split across reads (ESC in one chunk, the rest in the next).
- A lone Esc, Alt+key, Alt+Enter.
- Paste with embedded escape bytes and a missing end marker.
- Probe replies arriving before, during and after typing.
- Windows win32-input-mode records and focus reports.

## Performance checks

Frame p95 at or under 16 ms with 10,000 history rows; keypress echo at or
under 16 ms; no timers while idle; one write per frame.

## Review prompts

- What happens at 40 columns and at 20 rows?
- What does the person see with `NO_COLOR`, with 16 colors, on a light
  background, with `--plain`?
- Can a reply, a paste or a model string end up as keystrokes or as terminal
  commands?
- If the process dies here, is the terminal usable afterwards?
- Is there one hint for one action, in one place?

## Sources

- pi-tui README (differential render and width contract): https://raw.githubusercontent.com/badlogic/pi-mono/main/packages/tui/README.md
- Ratatui rendering notes (buffer diff idea): https://ratatui.rs/concepts/rendering/under-the-hood/
- Command Line Interface Guidelines: https://clig.dev
- Studied for ideas, not copied: gfargo and hyperb1iss tui-design skills
  (https://www.skills.sh/gfargo/skills/tui-design,
  https://www.skills.sh/hyperb1iss/hyperskills/tui-design)
