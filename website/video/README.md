# Rylow videos

Two [HyperFrames](https://github.com/heygen-com/hyperframes) projects (Apache-2.0):
`trailer/` (36 s, the storyline in `trailer/SPEC.md`) and `quickstart/` (38 s).

Everything on screen is recorded, not drawn:

- `recordings/site.webm`: the real site in Chrome (Playwright), install box to copy.
- `recordings/npm-install.json`: a real `npm install -g @rylow-ai/cli` (output and timing).
- `recordings/session.json`: the real Rylow TUI, every redraw, with a **scripted demo model**
  (real tools, a real file edit and a real vitest run). Both films say so in a small label.
- `recordings/vitest-*.ansi`: real vitest runs, failing and passing.
- The theme, model and `/undo` screens come from the site's CLI captures (`src/data/frames`).

Build and render (FFmpeg on PATH, or `HYPERFRAMES_FFMPEG_PATH` / `HYPERFRAMES_FFPROBE_PATH`):

```bash
node build.mjs <path-to-ffmpeg>   # quickstart/ (and shared assets)
node trailer.mjs                  # trailer/
cd trailer && npx hyperframes check && npx hyperframes render
```

The web files in `public/video/` are H.264 at 1080p and 720p with `+faststart`, plus a poster.
The films are silent: there is no music source without a HeyGen sign-in. To add a track, put it
in `<project>/assets/music.mp3` and add an `<audio id="music">` clip in `index.html`.
