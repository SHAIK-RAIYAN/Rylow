# SPEC: Rylow trailer ("The failing test" × "One prompt, twenty-one worlds")

The owner picked a mix of storylines A and C (STORYLINES.md): A's failing test, punch-in zooms on
the real diff and the pass; C's voice wave that becomes the prompt and the beat-locked theme and
model cuts ending on the violet dot.

GOAL:    The viewer thinks "I can just tell my terminal what to build, and it asks first", and
         remembers `npx @rylow-ai/cli`.
OUTPUT:  HyperFrames, 1920 x 1080, 30 fps.
TIME:    36 s x 30 = 1080 frames. Built on a 120 BPM grid for a future music bed:
         15 frames a beat, 60 frames a bar (2 s). Delivered silent (no music source without a
         HeyGen sign-in; see "Sound").

## LOOK: the terminal is the medium

- Ground: the terminal itself, Rylow dark `#0f1117`, full bleed whenever we are inside it. Outside
  it (pull-backs and the end card) the world is the site's own night landscape wallpaper
  (`assets/wallpaper-night.png`, rendered from the site's SVG), never a flat void.
- Ink: Rylow dark theme text `#e6e8ee`; muted `#8b90a0`. Every terminal colour is the captured one.
- Accent: violet `#9d7cff`, only on (1) the `=` that fixes the bug, (2) the dot of the mark.
  Green `#4ade80`-family only as vitest prints it for passing tests; red only as vitest prints it.
- Type: terminal text Geist Mono 400/700 on a fixed cell grid (cell = 0.6 em, line = 1.25 em,
  whole pixels). Captions Geist Sans 600, 72 px (6.7% of height), tracking -0.03 em; quiet lines
  Geist Sans 400, 40 px, `#8b90a0`. End-card wordmark is the brand SVG, never redrawn.
- Medium rules: text arrives the way a terminal prints it (whole rows, top to bottom, 2 frames a
  row) or as words land in the prompt; nothing fades and slides up. Box borders and blocks are
  drawn cells, as on the site. Window: macOS frame, 12 px radius, 30 px title bar, shadow
  0 30 px 70 px -10 px at 0.65.
- No grain, no vignette, no glow.

## OBJECTS

- The real Rylow screen (captured frames: typed, working, approval-edit, done, undone, 12 theme
  captures, 3 model captures), a macOS terminal window, vitest output (real runs), the hold-to-talk
  wave (the site's voice wave: a Gaussian line, 2 px, `#e6e8ee`), the 12 theme swatches (circles
  split diagonally into theme ground and accent), the R. mark and RYLOW. wordmark (brand SVGs).

## MOTION

- Enter: `expo.out` 0.5 s. Camera moves and pull-backs: `power2.inOut` 0.5 s. Punch-ins: 0.4 s
  `power3.inOut` to 1.8-2.2x, then hold dead still while the UI acts. Exits and zoom-through:
  `power3.in`, 40-50% of their entrance.
- Fast moves carry motion blur (`data-motion-blur="on"` on the root).
- Words landing in the prompt: per word `blur(6px)` to 0 and opacity 0 to 1 in 0.13 s, 0.1 s apart.
- Terminal printing: one row every 2 frames.
- Theme cuts: hard cuts on every beat (15 frames) for 12 themes = 6 s, each new theme arrives at
  scale 1.03 and settles to 1 in 0.25 s `expo.out`.
- Holds: a read line holds 0.5 s + 0.3 s a word. Hold 0.5 s before the payoff.

## SHOTS (frames at 30 fps)

1. 0-89 (0-3 s) THE FAILING TEST. Full-bleed terminal at 1.9x: vitest output prints row by row
   (real run). Hero move: the camera drifts nowhere; the rows print, the `× treats the exp moment as
   expired` row lands red, then the camera punches to `Tests 1 failed | 11 passed (12)` at 2.2x
   (frame 54-66) and holds. Reads: "1 failed". Hands off: the output dims to 30% and the prompt's
   empty line underlines it.
2. 90-179 (3-6 s) SAY IT. The underline is the wave: it rises from flat into the Gaussian as if a
   voice arrived (frame 92-110), and the words "fix the failing test in src/auth.ts" land word by
   word into the prompt box (frame 112-160). Caption (quiet, under the box): "Hold Space and say it."
   Hands off: the wave flattens back into the prompt box border (morph, 0.2 s).
3. 180-239 (6-8 s) THE WORKSPACE. Pull back 2.0x to 1x (0.6 s `power2.inOut`) from the prompt box
   to the whole Rylow window (typed frame, RYLOW wordmark at top) sitting on the night landscape.
   Reads: the window and wordmark. Hands off: Enter is pressed; the working frame replaces typed.
4. 240-359 (8-12 s) IT READS. Working frame. Whip punch to `Read src/auth.test.ts` (1.8x, frame
   246-258), whip to `Read src/auth.ts` (frame 290-302), whip to "The check is exclusive, so a
   token is still valid at its exp time." Reads: what it found. Hands off: the window scrolls up
   into the approval card.
5. 360-479 (12-16 s) ONE CHARACTER. Approval-edit frame, punch to the diff at 2.2x: the `-` row,
   then the `+` row; the `=` in `<=` flashes violet for 10 frames and stays violet. Quiet caption:
   "It shows you first." Then pull out to the card: `❯ 1. Yes` is chosen (frame 450), and the
   card collapses into `Edit src/auth.ts +1 −1` (morph, 0.2 s).
6. 480-569 (16-19 s) THE PASS. Hold 15 frames, then full-bleed terminal: the real passing vitest
   run prints; punch to `Tests 12 passed (12)` at 2.2x on the bar (frame 540). Reads: "12 passed".
7. 570-659 (19-22 s) THE NET. The done frame's `Run /undo to put the file back.` punch-in, then a
   cut to the undone frame's `Restored 1 file. src/auth.ts`. Caption: "/undo puts it back."
8. 660-899 (22-30 s) TWENTY-ONE WORLDS. The window at 1x; a hard cut on every beat swaps the whole
   window to the next of 12 theme captures (frame 660-839); the theme's name sits under the window
   (40 px quiet line, changes with the cut). Then 3 cuts on the beat to the model captures with the
   status line punched in at 2x: `qwen/qwen3-coder:free`, `qwen3-coder:30b`, `claude-sonnet-4-5`,
   with quiet lines "free", "local", "your key" (frame 840-899).
9. 900-959 (30-32 s) THE DOT. The 12 swatches line up under the last window, then slide together
   and merge into one violet dot at the centre (0.5 s `power3.inOut`); the window blurs 15 px and
   fades in 0.3 s behind it.
10. 960-1079 (32-36 s) END CARD. The dot is the dot of the mark: the R prints in pixel rows beside
    it (left to right, 0.3 s, as the CLI reveals its wordmark), then RYLOW. wipes in. Then
    `npx @rylow-ai/cli` in Geist Mono 44 px, held to the end (2.4 s). A quiet line under it:
    "Real Rylow interface. Scripted demo model."

## BANNED

- The defaults in references/spec.md: dark void with small floating elements, glow, neon,
  particles, purple/blue gradients, glass cards, everything centred (except the end card), fades
  and slide-ups, moving text while read, corner labels, HUD, three cards, a dimmed screenshot
  under a title, the logo in a corner.
- Typing into a prompt box as the opener (we open on the failing test).
- Any drawn screen that is not a capture or a real run; any invented label or number.
- Pulsing selection rows, click rings, bounce on UI.

## QA

- f30: failing rows printing, red row readable (≥ 26 px glyphs). f66: "1 failed" fills ≥ 40%
  of width. f150: all words in the prompt, wave visible. f210: whole window on the landscape.
  f300: "Read src/auth.ts" punched in. f420: violet `=` in the + row. f560: "12 passed" fills
  ≥ 40% width. f640: "Restored 1 file". f700, f780: two different themes, names under the
  window. f870: a model name punched in. f940: swatches merging. f1050: end card, wordmark 15-30%
  of width, command readable.

## Sound

Planned for a 120 BPM bed (tense minimal pulse building to a bright lift on the pass, frame 540),
cuts on the beat in shot 8, a riser into the mark at frame 960. Delivered silent: there is no music
source here without a HeyGen sign-in. To add one, drop a track at `assets/music.mp3` and add an
`<audio id="music">` clip on its own lane in index.html.
