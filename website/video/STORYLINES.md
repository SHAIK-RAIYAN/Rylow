# Rylow videos: storylines

Made with HyperFrames (heygen-com/hyperframes, Apache-2.0), following its `story.md` and
`types/launch.md`. Every screen is a real Rylow capture (the same frames the site draws); no
mock-ups. Facts only from the Rylow README and guide.

**The one thing to remember:** "I can tell my terminal what to build, and it asks before it
touches anything."

Assumptions: trailer 30 to 40 s, how-to 20 to 25 s, both 16:9 at 1920×1080, 30 fps. Music only,
no voice-over; a royalty-free track or none (no paid HeyGen voice or catalog music).

---

## The how-to (fixed by the brief, V1)

Copy, paste, install, `rylow`, prompt, it works. One continuous take, nothing else.

- First 2 s: the site's install box, cursor clicks Copy, the check draws.
- Beats: copy → paste into a terminal → `npm install -g @rylow-ai/cli` runs (1 s) → `rylow` →
  RYLOW wordmark and welcome box → "fix the failing test in src/auth.ts" typed → reads →
  diff → Yes → done → end card with the command.

---

## Trailers (pick one)

### A. The failing test (recommended: a stranger knows this exact moment)

Device: a moment in someone's day. Form: one continuous camera through the real terminal,
with fast punch-in zooms on each beat. A red failing test, one sentence typed, a one-character fix
you can read, and the test goes green. You feel the relief, then the safety net.

- First 2 s: black, then `FAIL src/auth.test.ts` in red types itself, zoomed in to fill the frame.
- Beats: failing test → `npx @rylow-ai/cli` → wordmark reveal → the prompt typed → Read, Read
  (whip cuts) → zoom into the diff, `<` becomes `<=` → "Edit file?" → Yes → tests pass →
  "/undo puts it back" → 12 themes whip past in 1.5 s → end card: RYLOW. and `npx @rylow-ai/cli`.
- Look: #09090b ground, Geist Sans for type, real terminal cells, violet #9d7cff as the one
  accent; green only for the pass.
- Sound: a steady low pulse that builds; one soft tick on each keypress cut; a lift on the pass.

### B. It asks first

Device: the feature as the hook. Form: starts tight on one approval card, then pulls back and
back again until the whole session and the model behind it are in view. Trust is the story: every
reveal is a moment where you stay in control.

- First 2 s: full frame "Edit file?" with the diff, cursor resting on "1. Yes".
- Beats: approval card → pull back to the session → "Run command? npm test" → "No, tell Rylow
  what to do instead" → it adapts → `/undo` "Restored 1 file" → the status-line model swaps
  free / local / your key → end card.
- Look: same ground and type; very slow, smooth camera (no whips), large kinetic captions in
  muted ink with one word in full white per line.
- Sound: sparse piano or pad, a held note under each approval, silence before the end card.

### C. One prompt, twenty-one worlds (the bold one)

Device: the result first, then the voice that made it. Form: match cuts on the beat; the same
session replays while every cut swaps the theme, the model and the moment.

- First 2 s: a hold-to-talk wave rises from a flat line; "add a retry to the fetch in src/api.ts"
  lands in the prompt word by word.
- Beats: voice wave → words land → session plays, cutting Catppuccin → Nord → Gruvbox →
  Dracula → GitHub Light on every bar → model name swaps on the same cuts → all 12 swatches
  collapse into the violet dot → RYLOW. end card.
- Look: each cut takes the theme's own ground; type stays white-on-ground Geist; the violet dot
  is the thread through every cut.
- Sound: an up-tempo track at about 120 BPM, cuts locked to the beat, a riser into the end card.
