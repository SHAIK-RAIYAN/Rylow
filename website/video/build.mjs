// Builds the two HyperFrames projects (quickstart/, trailer/) from the real recordings in
// recordings/ and the shared renderer in shared/. Run: node build.mjs [ffmpeg path]
// Everything on screen comes from a recording: the site (a browser recording of the real page),
// npm's real output and timing, the Rylow TUI redrawn frame by frame (scripted demo model, real
// tools and a real vitest run), and real vitest runs. Beat times are read from the recordings.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const site = path.resolve(here, "..");
const rec = (f) => path.join(here, "recordings", f);
const FFMPEG = process.argv[2] ?? process.env.HYPERFRAMES_FFMPEG_PATH ?? "ffmpeg";

// ---- shared pieces -------------------------------------------------------------------------
const FONTS = [
  ["geist-sans/Geist-Regular.woff2", "Geist-Regular.woff2"],
  ["geist-sans/Geist-SemiBold.woff2", "Geist-SemiBold.woff2"],
  ["geist-mono/GeistMono-Regular.woff2", "GeistMono-Regular.woff2"],
  ["geist-mono/GeistMono-SemiBold.woff2", "GeistMono-SemiBold.woff2"],
];
const LETTERS = (() => {
  const src = readFileSync(path.join(site, "src/components/brand/logo.tsx"), "utf8");
  const block = src.slice(src.indexOf("export const LETTERS ="), src.indexOf(";", src.indexOf("export const LETTERS =")));
  return [...block.matchAll(/"([^"]+)"/g)].map((m) => m[1]).join("");
})();

function prepare(project) {
  const assets = path.join(here, project, "assets");
  mkdirSync(path.join(assets, "fonts"), { recursive: true });
  for (const [from, to] of FONTS) copyFileSync(path.join(site, "node_modules/geist/dist/fonts", from), path.join(assets, "fonts", to));
  copyFileSync(path.join(here, "shared/term.js"), path.join(assets, "term.js"));
  copyFileSync(path.join(here, "shared/term.css"), path.join(assets, "term.css"));
  copyFileSync(rec("wallpaper-night.png"), path.join(assets, "wallpaper-night.png"));
  return assets;
}

const FONT_CSS = `
@font-face { font-family: "Geist"; src: url("assets/fonts/Geist-Regular.woff2") format("woff2"); font-weight: 400; }
@font-face { font-family: "Geist"; src: url("assets/fonts/Geist-SemiBold.woff2") format("woff2"); font-weight: 600; }
@font-face { font-family: "Geist Mono"; src: url("assets/fonts/GeistMono-Regular.woff2") format("woff2"); font-weight: 400; }
@font-face { font-family: "Geist Mono"; src: url("assets/fonts/GeistMono-SemiBold.woff2") format("woff2"); font-weight: 600; }`;

// ---- the recordings ------------------------------------------------------------------------
const session = JSON.parse(readFileSync(rec("session.json"), "utf8"));
const npm = JSON.parse(readFileSync(rec("npm-install.json"), "utf8"));
const marks = JSON.parse(readFileSync(rec("site-marks.json"), "utf8"));
const text = (f) => f.lines.map((r) => r.map((x) => x.t).join(""));
/** First time (ms) a frame shows `s`, and the row it is on. */
function first(frames, s) {
  for (const f of frames) {
    const rows = text(f);
    const row = rows.findIndex((l) => l.includes(s));
    if (row >= 0) return { t: f.t, row };
  }
  throw new Error(`never shown: ${s}`);
}

// The shell before Rylow: the real npm output and timing, in the same 92 x 30 grid.
const FG = "#e6e8ee";
const MUTED = "#8b90a0";
const CURSOR = { t: " ", bg: FG };
const prompt = () => [{ t: "~/projects/api", fg: "#7dd3fc" }, { t: " $ ", fg: MUTED }];
function shellFrames() {
  const blank = () => Array.from({ length: 30 }, () => []);
  const frames = [];
  const at = (t, rows) => frames.push({ t, lines: rows });
  const cmd = "npm install -g @rylow-ai/cli";
  const npmLine = npm.events.map((e) => e.s).join("").split("\n").find((l) => l.startsWith("added"));
  let r = blank();
  r[0] = [...prompt(), CURSOR];
  at(0, r);
  r = blank();
  r[0] = [...prompt(), { t: cmd, fg: FG }, CURSOR];
  at(500, r); // pasted
  const enter = 1100;
  r = blank();
  r[0] = [...prompt(), { t: cmd, fg: FG }];
  r[1] = [CURSOR];
  at(enter, r);
  const done = enter + npm.events.find((e) => e.s.includes("added")).t; // npm's real duration
  const after = () => {
    const x = blank();
    x[0] = [...prompt(), { t: cmd, fg: FG }];
    x[2] = [{ t: npmLine, fg: FG }];
    return x;
  };
  r = after();
  r[4] = [...prompt(), CURSOR];
  at(done, r);
  let t = done + 700;
  let typed = "";
  for (const c of "rylow") {
    typed += c;
    r = after();
    r[4] = [...prompt(), { t: typed, fg: FG }, CURSOR];
    at(t, r);
    t += 85;
  }
  return { frames, end: t + 450, typeAt: done + 700 };
}

// ---- quick-start ---------------------------------------------------------------------------
function quickstart() {
  const assets = prepare("quickstart");
  execFileSync(FFMPEG, ["-loglevel", "error", "-y", "-i", rec("site.webm"), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "16", "-preset", "slow", "-an", path.join(assets, "site.mp4")]);
  const shell = shellFrames();
  writeFileSync(path.join(assets, "frames.js"), `window.SHELL = ${JSON.stringify(shell.frames)};\nwindow.SESSION = ${JSON.stringify(session.frames)};\n`);

  // Timeline (seconds). The site recording starts once the page has loaded.
  const SITE_IN = (marks.loaded + 80) / 1000;
  const SITE_LEN = (marks.end - marks.loaded - 80) / 1000;
  const s = (ms) => (ms - marks.loaded - 80) / 1000; // site-recording ms -> composition seconds
  const MORPH = SITE_LEN;
  const SHELL0 = MORPH + 0.7;
  const TUI0 = SHELL0 + shell.end / 1000;
  const last = session.frames.at(-1).t;
  // The recorder keeps only changed frames: the last one is when the screen stopped changing,
  // so the final answer gets its own hold here (0.5 s + 0.3 s a word, about 2.6 s).
  const END0 = TUI0 + last / 1000 + 2.6;
  const TOTAL = END0 + 4.4;
  const T = (ms) => TUI0 + ms / 1000;

  const read = first(session.frames, "I'll read the test first.");
  const edit = first(session.frames, "Edit file?");
  const run = first(session.frames, "Run command?");
  const pass = first(session.frames, "Tests  12 passed (12)");
  const fin = first(session.frames, "all 12 tests pass");

  // Window geometry (frame px): the terminal is 92 x 30 cells of 14 x 29 px.
  const W = { left: 304, top: 150, width: 1312, bar: 36, padX: 12, padY: 10, cell: 14, line: 29 };
  const rowY = (r) => W.top + W.bar + W.padY + r * W.line + W.line / 2;
  const CX = 960;
  const cam = (t, s, y, dur = 0.55, ease = "power3.inOut", x = CX) =>
    `tl.to("#qs-cam", { scale: ${s}, x: ${(s * (CX - x)).toFixed(1)}, y: ${(s * (540 - y)).toFixed(1)}, duration: ${dur}, ease: "${ease}" }, ${t.toFixed(3)});
      tl.to("#qs-scrim", { opacity: ${s > 1 ? 1 : 0}, duration: ${dur}, ease: "${ease}" }, ${t.toFixed(3)});`;
  // Site punch-in: the install box, measured in the recording (footage scaled by 1312/1920).
  const k = W.width / 1920;
  const box = { x: W.left + 744 * k, y: W.top + W.bar + 400 * k };

  const captions = [
    { id: "c1", at: 0.35, until: s(marks["hover-bun"]) - 0.5, a: "Start on the site.", b: "Everything begins with one command." },
    { id: "c2", at: s(marks["hover-bun"]) - 0.3, until: s(marks["click-copy"]) - 0.35, a: "Pick your package manager.", b: "npm, pnpm, yarn, bun or npx." },
    { id: "c3", at: s(marks["click-copy"]) - 0.2, until: MORPH + 0.25, a: "Copy the command.", b: "" },
    { id: "c4", at: SHELL0 + 0.1, until: SHELL0 + shell.typeAt / 1000 - 0.2, a: "Paste it in a terminal.", b: "npm installs Rylow in seconds." },
    { id: "c5", at: SHELL0 + shell.typeAt / 1000, until: T(1500), a: "Then run rylow.", b: "" },
    { id: "c6", at: T(1600), until: T(read.t) - 0.1, a: "Ask in plain words.", b: "" },
    { id: "c7", at: T(read.t), until: T(edit.t) - 0.1, a: "It reads the code first.", b: "" },
    { id: "c8", at: T(edit.t), until: T(run.t) - 0.1, a: "Approve the edit.", b: "You see the exact change." },
    { id: "c9", at: T(run.t), until: T(pass.t) - 0.1, a: "Approve the test run.", b: "It shows what will run, and where." },
    { id: "c10", at: T(pass.t), until: END0 - 0.15, a: "Done.", b: "All 12 tests pass." },
  ];
  const captionHtml = captions
    .map((c) => `      <p id="${c.id}" class="cap clip" data-start="${c.at.toFixed(3)}" data-duration="${(c.until - c.at).toFixed(3)}" data-track-index="3"><span class="w">${c.a}</span>${c.b ? ` <span class="w m">${c.b}</span>` : ""}</p>`)
    .join("\n");
  const captionTl = captions
    .map((c) => {
      const len = c.until - c.at;
      return [
        `tl.fromTo("#${c.id} .w", { opacity: 0, filter: "blur(8px)" }, { opacity: 1, filter: "blur(0px)", duration: 0.2, ease: "power4.out", stagger: 0.09 }, ${c.at.toFixed(3)});`,
        `tl.to("#${c.id} .w", { opacity: 0, filter: "blur(6px)", duration: 0.14, ease: "power2.in" }, ${(c.at + len - 0.16).toFixed(3)});`,
      ].join("\n      ");
    })
    .join("\n      ");

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=1920, height=1080" />
    <script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script>
    <script src="assets/term.js"></script>
    <script src="assets/frames.js"></script>
    <link rel="stylesheet" href="assets/term.css" />
    <style>
      ${FONT_CSS}
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body { width: 1920px; height: 1080px; overflow: hidden; background: #09090b; }
      #root { position: relative; width: 1920px; height: 1080px; overflow: hidden; font-family: "Geist", sans-serif; }
      .wall { position: absolute; inset: 0; width: 1920px; height: 1080px; object-fit: cover; }
      #qs-cam { position: absolute; inset: 0; transform-origin: 960px 540px; }
      .win { position: absolute; left: ${W.left}px; top: ${W.top}px; width: ${W.width}px; border-radius: 12px; overflow: hidden; background: #0f1117;
        box-shadow: 0 0 0 1px rgb(255 255 255 / .1), inset 0 1px 0 rgb(255 255 255 / .06), 0 50px 120px -30px rgb(0 0 0 / .75), 0 18px 40px -16px rgb(0 0 0 / .5); }
      .bar { position: relative; height: ${W.bar}px; display: flex; align-items: center; gap: 8px; padding: 0 15px; background: #1b1d26; box-shadow: inset 0 -1px 0 rgb(0 0 0 / .6); }
      .bar i { width: 13px; height: 13px; border-radius: 50%; display: block; }
      .bar b { position: absolute; inset: 0; display: grid; place-items: center; font: 500 14px/1 "Geist", sans-serif; color: #9aa0b4; }
      #qs-body { position: relative; height: 738px; overflow: hidden; }
      #qs-site { position: absolute; left: 0; top: 0; width: ${W.width}px; height: 738px; object-fit: cover; }
      .term { position: absolute; left: 0; top: 0; width: ${W.width}px; padding: ${W.padY}px ${W.padX}px; color: ${FG};
        --term-size: ${(W.cell / 0.6).toFixed(3)}px; --term-line: ${W.line}px; font-family: "Geist Mono", monospace; }
      .term .term-row { height: ${W.line}px; }
      #qs-shell, #qs-tui { opacity: 0; visibility: hidden; }
      .term-screen-like { font-family: "Geist Mono", monospace; }
      #qs-scrim { position: absolute; left: 0; right: 0; top: 0; height: 250px; opacity: 0; pointer-events: none;
        background: linear-gradient(rgb(9 9 14 / .94) 0%, rgb(9 9 14 / .86) 52%, rgb(9 9 14 / 0) 100%); }
      .cap { position: absolute; left: ${W.left}px; top: 58px; font: 600 40px/1.1 "Geist", sans-serif; letter-spacing: -0.03em; color: #fafafa; white-space: nowrap; }
      .cap .m { color: #8b90a0; }
      .cap .w { display: inline-block; }
      #qs-end { position: absolute; inset: 0; display: grid; place-items: center; }
      #qs-end .lock { display: flex; align-items: center; gap: 34px; }
      #qs-mark { width: 128px; height: 128px; }
      #qs-word { width: 560px; height: 100px; }
      #qs-cmd { position: absolute; left: 0; right: 0; top: 650px; text-align: center; font: 400 40px/1 "Geist Mono", monospace; color: #fafafa; }
      #qs-cmd .d { color: #8b90a0; }
      #qs-cmd .v { color: #9d7cff; }
      #qs-note { position: absolute; left: 0; right: 0; top: 1030px; text-align: center; font: 400 15px/1 "Geist", sans-serif; color: rgb(139 144 160 / .55); }
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="main" data-start="0" data-duration="${TOTAL.toFixed(3)}" data-width="1920" data-height="1080" data-motion-blur="on">
      <img id="qs-wall" class="wall clip" src="assets/wallpaper-night.png" alt="" data-start="0" data-duration="${TOTAL.toFixed(3)}" data-track-index="0" />
      <div id="qs-cam">
        <div id="qs-win" class="win">
          <div class="bar"><i style="background:#ff5f57"></i><i style="background:#febc2e"></i><i style="background:#28c840"></i><b id="qs-title" data-layout-ignore>Rylow — The AI coding agent for your terminal</b></div>
          <div id="qs-body">
            <video id="qs-site" class="clip" src="assets/site.mp4" data-start="0" data-duration="${(MORPH + 0.1).toFixed(3)}" data-media-start="${SITE_IN.toFixed(3)}" data-track-index="2" muted playsinline></video>
            <div id="qs-shell" class="term term-screen" data-layout-ignore></div>
            <div id="qs-tui" class="term term-screen" data-layout-ignore></div>
          </div>
        </div>
      </div>
      <div id="qs-scrim"></div>
${captionHtml}
      <div id="qs-end" class="clip" data-start="${END0.toFixed(3)}" data-duration="${(TOTAL - END0).toFixed(3)}" data-track-index="4">
        <div class="lock">
          <svg id="qs-word" viewBox="0 0 112 20" shape-rendering="crispEdges"><path fill="#fafafa" d="${LETTERS}"/><path fill="#9d7cff" d="M108 16h4v4h-4z"/></svg>
        </div>
        <p id="qs-cmd"><span class="d">$</span> npm install -g <span class="v">@rylow-ai/cli</span></p>
        <p id="qs-note" data-layout-ignore>Real Rylow interface. Scripted demo model.</p>
      </div>
    </div>
    <script>
      window.__timelines = window.__timelines || {};
      const tl = gsap.timeline({ paused: true });
      const shell = RylowTerm.player(document.getElementById("qs-shell"), window.SHELL);
      const tui = RylowTerm.player(document.getElementById("qs-tui"), window.SESSION);
      // The terminals redraw from timeline time only, so any seek shows the same frame.
      const sp = { ms: 0 };
      const tp = { ms: 0 };
      tl.fromTo(sp, { ms: 0 }, { ms: ${shell.end}, duration: ${(shell.end / 1000).toFixed(3)}, ease: "none", onUpdate: () => shell.at(sp.ms), onStart: () => shell.at(0) }, ${SHELL0.toFixed(3)});
      tl.fromTo(tp, { ms: 0 }, { ms: ${last}, duration: ${(last / 1000).toFixed(3)}, ease: "none", onUpdate: () => tui.at(tp.ms), onStart: () => tui.at(0) }, ${TUI0.toFixed(3)});

      // Open: the window rises into place.
      tl.fromTo("#qs-win", { y: 40, opacity: 0 }, { y: 0, opacity: 1, duration: 0.6, ease: "expo.out" }, 0);
      // Site: punch in on the install box while the manager is picked and the command copied.
      ${cam(s(marks["hover-bun"]) - 0.75, 1.9, box.y, 0.6, "power3.inOut", box.x)}
      ${cam(MORPH - 0.55, 1, 540, 0.5, "power2.inOut")}
      // The browser becomes the terminal: the page blurs away, the window grows to the terminal's height.
      tl.to("#qs-site", { opacity: 0, filter: "blur(10px)", duration: 0.25, ease: "power2.in" }, ${(MORPH - 0.18).toFixed(3)});
      tl.to("#qs-body", { height: ${30 * W.line + 2 * W.padY}, duration: 0.5, ease: "power3.inOut" }, ${MORPH.toFixed(3)});
      tl.set("#qs-title", { textContent: "api — rylow — 92×30" }, ${(MORPH + 0.3).toFixed(3)});
      tl.fromTo("#qs-shell", { autoAlpha: 0, filter: "blur(6px)" }, { autoAlpha: 1, filter: "blur(0px)", duration: 0.25, ease: "power4.out" }, ${(SHELL0 - 0.25).toFixed(3)});
      tl.set("#qs-shell", { autoAlpha: 0 }, ${TUI0.toFixed(3)});
      tl.set("#qs-tui", { autoAlpha: 1 }, ${TUI0.toFixed(3)});
      // Rylow: the camera goes where the session is.
      ${cam(T(1450), 1.45, rowY(23))}
      ${cam(T(read.t) - 0.1, 1, 540, 0.6, "power2.inOut")}
      ${cam(T(edit.t) + 0.05, 1.4, rowY(edit.row + 5))}
      ${cam(T(run.t) + 0.05, 1.4, rowY(run.row + 4))}
      ${cam(T(pass.t) + 0.05, 1.42, rowY(pass.row))}
      ${cam(T(fin.t) + 0.15, 1, 540, 0.5, "power2.inOut")}
      // End: the window leaves, the mark is printed row by row, the command holds.
      tl.to("#qs-cam", { scale: 0.92, opacity: 0, filter: "blur(12px)", duration: 0.35, ease: "power3.in" }, ${(END0 - 0.35).toFixed(3)});
      // The wordmark prints left to right, as the CLI reveals its own (300 ms in the TUI).
      tl.fromTo("#qs-word", { clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0% 0 0)", duration: 0.5, ease: "none" }, ${(END0 + 0.2).toFixed(3)});
      tl.fromTo("#qs-cmd", { opacity: 0, filter: "blur(8px)" }, { opacity: 1, filter: "blur(0px)", duration: 0.2, ease: "power4.out" }, ${(END0 + 1.05).toFixed(3)});
      tl.fromTo("#qs-note", { opacity: 0 }, { opacity: 1, duration: 0.3, ease: "power2.out" }, ${(END0 + 1.3).toFixed(3)});
      ${captionTl}
      window.__timelines["main"] = tl;
    </script>
  </body>
</html>
`;
  writeFileSync(path.join(here, "quickstart", "index.html"), html);
  console.log(`quickstart: ${TOTAL.toFixed(2)} s; tui at ${TUI0.toFixed(2)} s; edit ${T(edit.t).toFixed(2)} run ${T(run.t).toFixed(2)} pass ${T(pass.t).toFixed(2)}`);
}

quickstart();
