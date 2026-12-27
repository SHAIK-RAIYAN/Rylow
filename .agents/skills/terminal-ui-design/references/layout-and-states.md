# Layout, hierarchy and states (reference)

## Hierarchy before borders

- Use whitespace, weight (bold) and a 2-cell indent first. One blank row
  separates groups better than a box.
- Rylow keeps borders for the composer and for dialogs. A box inside a box is
  always wrong.
- Spacing: one blank row between groups, one cell of inner padding, two cells
  between table columns. Dialogs take 60 to 80 percent of the width, at most
  about 80 columns and at least 30.

## Breakpoints

| Width | Treatment |
|---|---|
| 120 and up | Full layout. Prose stays near 100 columns. |
| 80 to 119 | Standard. |
| 60 to 79 | Fold to one column, drop secondary segments from the status line. |
| 40 to 59 | Drop the timer, then the hint; wrap errors, never cut them. |
| Below the minimum | "terminal too small, need WxH"; quit still works. |

80x24 is a test baseline, not a requirement. Test by splitting a pane.

Under width pressure drop things in a fixed order, least valuable first, and
test each step: elapsed timer, then key hint, then secondary status segments.

## Streaming and scrolling

- Follow the bottom while streaming; scrolling up pauses follow; returning to
  the bottom resumes it. Show a one-row pill ("N new lines") while paused.
- While scrolled up, anchor the view to a block and row so reflow and
  streaming never move it.
- Never throttle streamed text artificially.
- Committed history is blocks that are laid out again at the current width.
  Do not keep text wrapped at an old width.

## States every screen designs

Initial, loading, streaming, empty, partial, success, error, interrupted,
disconnected or stale, too small. For each: what happened, what to do next, a
glyph or label.

- Status messages start with a label or glyph (success, warning, failure).
- The footer shows only keys valid right now; `?` opens the full list.
- Errors: plain language, a suggested fix, the most important line last,
  group repeats, red used sparingly. Long errors wrap. A toast alone is not a
  durable place for an error.
- Modality is shown by border, title and changed hints, not by dimming.

## Copy

Short, plain words. One hint in one place. Say "Working" not "Processing
request". Elapsed time as 9s, 1m 05s, 1h 02m. Prefer verbs and file names
over ceremony.

## Clutter audit

Count border depth (at most 1), cues per state (one color, one non-color),
always-on markers (none), chrome rows versus content rows at 24 rows, and run
the removal test on every element.

## Sources

- Command Line Interface Guidelines: https://clig.dev
- pi-tui README (render contract): https://raw.githubusercontent.com/badlogic/pi-mono/main/packages/tui/README.md
- Claude Code accessibility notes (linear mode idea): https://code.claude.com/docs/en/accessibility
- Studied for ideas, not copied: gfargo and hyperb1iss tui-design skills
  (https://www.skills.sh/gfargo/skills/tui-design,
  https://www.skills.sh/hyperb1iss/hyperskills/tui-design)
