# Terminal protocols (reference)

Paraphrased working notes, written for Rylow. Read the cited sources for the
exact wire formats.

## The startup probe

- One batched query after the first paint: DECRQM `?2026` (synchronized
  output), DECRQM `?2027` (grapheme clusters), `CSI ? u` (kitty keyboard
  flags), `CSI > 0 q` (XTVERSION), OSC 11 `?` (background), and DA1 (`CSI c`)
  last. Terminals answer in order and every terminal answers DA1, so the DA1
  reply means no more answers are coming.
- Time limit: 150 ms locally, 1 s when `SSH_CONNECTION`, `SSH_CLIENT` or
  `SSH_TTY` is set. Never probe again. Never wait for it before painting.
- Replies must never reach the composer. Take them out of the input stream
  before the key decoder sees it, and keep the decoder able to swallow late
  replies (CSI, OSC and DCS sequences) after the time limit.
- A missing reply never lowers what the environment guess says. The probe only
  upgrades: sync output, kitty keyboard, an auto theme's light or dark choice.
- Skip the probe for non-TTY, `TERM=dumb` and GNU screen. tmux answers some
  queries itself; accept kitty keyboard under tmux only when it was reported.
- Rylow code: `packages/tui/src/caps/probe.ts` (`ProbeParser`,
  `PROBE_QUERY`), used by `PiTuiRenderer.start`.

## Synchronized output (DEC 2026)

Wrap each frame in `CSI ? 2026 h` ... `CSI ? 2026 l` so the terminal shows it
at once. Always send the closing sequence, also on error paths. It is an
enhancement: unsupported terminals ignore it. Build each frame as one write.

## Bracketed paste (2004)

A paste arrives between `CSI 200 ~` and `CSI 201 ~`. Treat it as one text
event, buffer across chunks (the end marker can be split), flush after an
idle timeout if the end never comes, and cap memory. Without bracketed
paste, several printable characters plus an Enter in one read can only be a
paste: do not submit.

## Keyboard

- Legacy bytes make Ctrl+I equal Tab and Ctrl+M equal Enter; Shift+Enter is
  usually indistinguishable from Enter. Offer Alt+Enter and Ctrl+J as the
  newline keys.
- xterm modifyOtherKeys level 2 (`CSI > 4 ; 2 m`) and the kitty keyboard
  protocol (`CSI > 1 u` push, `CSI < u` pop) make modified keys
  distinguishable. Pop on every exit path. tmux needs `extended-keys` on.
- A lone Esc is ambiguous with the start of an Alt or CSI sequence: wait a
  short time (50 ms locally, 100 ms over SSH) and then call it Esc.
- Windows: ConPTY can send win32-input-mode records
  `CSI Vk ; Sc ; Uc ; Kd ; Cs ; Rc _` (virtual key, scan code, character,
  key down, control state, repeat). Decode key-down records, drop key-up and
  bare modifiers, and treat Ctrl+Alt as AltGr when a character is present.

## Focus reporting (?1004)

`CSI ? 1004 h` makes the terminal send `CSI I` and `CSI O`. Enable it only
when something uses it (notifications), disable on exit, and decode the
sequences only while enabled so they never show up as text.

## Notifications

Ring attention only when the terminal is unfocused and something waits for
the person (approval, question). OSC 9 shows a desktop message in iTerm2,
WezTerm, Ghostty and Windows Terminal; use the bell (BEL) elsewhere and under
tmux or screen (they drop OSC 9 unless passthrough is configured). Keep the
text to one short sanitized line and rate-limit.

## Other sequences

- OSC 8 hyperlinks: only on a TTY that supports them; always keep the visible
  URL or text as the fallback.
- OSC 11 background query: the Linux console, PuTTY, mosh and screen never
  answer; the time limit covers that. `COLORFGBG` is a cheap first guess.
- OSC 52 (clipboard) and OSC 0/2 (title): never let untrusted text emit
  them.
- Alternate screen (`?1049`): only fullscreen mode. Inline mode keeps the
  terminal's scrollback.

## Resize

POSIX sends SIGWINCH; Windows does not. Listen to stdout `resize`, and also
compare `stdout.columns` and `stdout.rows` with the last known size on each
render. Act only on a real change (repaint once), so there are no spurious
redraws.

## Multiplexers, SSH, Windows consoles

- tmux and screen sit between the app and the terminal: start from the
  conservative baseline and let the probe raise it.
- SSH: `COLORTERM` is often dropped; use longer time limits; sequences can
  arrive split across packets.
- Windows Terminal supports truecolor, sync output and OSC 8; legacy conhost
  needs square box corners and a plain spinner.

## Sources

- Kitty keyboard protocol: https://sw.kovidgoyal.net/kitty/keyboard-protocol/
- Synchronized output (contour spec): https://contour-terminal.org/vt-extensions/synchronized-output/
- XTerm control sequences: https://invisible-island.net/xterm/ctlseqs/ctlseqs.html
- Win32 input mode (Windows Terminal): https://github.com/microsoft/terminal/blob/main/doc/specs/%234999%20-%20Improved%20keyboard%20handling%20in%20Conpty.md
- Grapheme clusters mode 2027: https://github.com/contour-terminal/terminal-unicode-core
- pi-tui README (render and input design): https://raw.githubusercontent.com/badlogic/pi-mono/main/packages/tui/README.md
- Agent skill sources studied (ideas only, text not copied):
  gfargo tui-design (https://www.skills.sh/gfargo/skills/tui-design) and
  hyperb1iss tui-design (https://www.skills.sh/hyperb1iss/hyperskills/tui-design)
