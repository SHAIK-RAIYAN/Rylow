// Builds the trailer (trailer/index.html) per trailer/SPEC.md: storylines A + C. Run after
// build.mjs (which prepares shared assets): node trailer.mjs
// Every screen is real: vitest's failing run (real output), the recorded Rylow session (scripted
// demo model, real tools, a real vitest run), the /undo capture, 12 theme and 3 model captures.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const site = path.resolve(here, "..");
const rec = (f) => path.join(here, "recordings", f);

const FONTS = [
  ["geist-sans/Geist-Regular.woff2", "Geist-Regular.woff2"],
  ["geist-sans/Geist-SemiBold.woff2", "Geist-SemiBold.woff2"],
  ["geist-mono/GeistMono-Regular.woff2", "GeistMono-Regular.woff2"],
  ["geist-mono/GeistMono-SemiBold.woff2", "GeistMono-SemiBold.woff2"],
];
const assets = path.join(here, "trailer", "assets");
mkdirSync(path.join(assets, "fonts"), { recursive: true });
for (const [from, to] of FONTS) copyFileSync(path.join(site, "node_modules/geist/dist/fonts", from), path.join(assets, "fonts", to));
for (const f of ["term.js", "term.css"]) copyFileSync(path.join(here, "shared", f), path.join(assets, f));
copyFileSync(rec("wallpaper-night.png"), path.join(assets, "wallpaper-night.png"));

const LETTERS = (() => {
  const src = readFileSync(path.join(site, "src/components/brand/logo.tsx"), "utf8");
  const at = src.indexOf("export const LETTERS =");
  return [...src.slice(at, src.indexOf(";", at)).matchAll(/"([^"]+)"/g)].map((m) => m[1]).join("");
})();

// ---- recordings ----
const session = JSON.parse(readFileSync(rec("session.json"), "utf8")).frames;
const F = (name) => JSON.parse(readFileSync(path.join(site, "src/data/frames", name), "utf8"));
const hero = F("hero-dark.json");
const undo = F("undo-dark.json");
const themes = F("themes.json");
const models = F("models.json");
const themeList = readFileSync(path.join(site, "src/data/themes.ts"), "utf8")
  .match(/\{[^{}]*id: "[^"]+"[^{}]*\}/g)
  .map((b) => ({
    id: b.match(/id: "([^"]+)"/)[1],
    name: b.match(/name: "([^"]+)"/)[1],
    bg: b.match(/bg: "([^"]+)"/)[1],
    accent: b.match(/accent: "([^"]+)"/)[1],
  }));
const text = (lines) => lines.map((r) => r.map((x) => x.t).join(""));
function first(frames, s) {
  for (const f of frames) {
    const row = text(f.lines).findIndex((l) => l.includes(s));
    if (row >= 0) return { t: f.t, row };
  }
  throw new Error(`never shown: ${s}`);
}
const atT = (t) => session.filter((f) => f.t <= t).at(-1);

// vitest's real ANSI output to colour runs, cut to 92 columns.
const ANSI_FG = { 31: "#f87171", 32: "#4ade80", 33: "#facc15", 36: "#67e8f9", 90: "#8b90a0" };
const ANSI_BG = { 41: "#ef4444", 42: "#22c55e", 46: "#06b6d4" };
function ansiRows(src) {
  return src
    .replace(/\r/g, "")
    .split("\n")
    .map((raw) => {
      const runs = [];
      let st = {};
      let buf = "";
      const flush = () => {
        if (!buf) return;
        const r = { t: buf };
        if (st.fg) r.fg = st.fg;
        if (st.bg) {
          r.bg = st.bg;
          if (!st.fg) r.fg = "#0f1117";
        }
        if (st.b) r.b = 1;
        if (st.d) r.d = 1;
        runs.push(r);
        buf = "";
      };
      let i = 0;
      while (i < raw.length) {
        const m = raw.slice(i).match(/^\x1b\[([0-9;]*)m/);
        if (m) {
          flush();
          for (const c of (m[1] || "0").split(";").map(Number)) {
            if (c === 0) st = {};
            else if (c === 1) st = { ...st, b: 1 };
            else if (c === 2) st = { ...st, d: 1 };
            else if (c === 22) st = { ...st, b: 0, d: 0 };
            else if (c === 39) st = { ...st, fg: undefined };
            else if (c === 49) st = { ...st, bg: undefined };
            else if (ANSI_FG[c]) st = { ...st, fg: ANSI_FG[c] };
            else if (ANSI_BG[c]) st = { ...st, bg: ANSI_BG[c] };
          }
          i += m[0].length;
          continue;
        }
        buf += raw[i++];
      }
      flush();
      const out = [];
      let n = 0;
      for (const r of runs) {
        if (n >= 92) break;
        const take = Array.from(r.t).slice(0, 92 - n);
        out.push({ ...r, t: take.join("") });
        n += take.length;
      }
      return out;
    });
}
const rowText = (row) => row.map((r) => r.t).join("");
const fail = ansiRows(readFileSync(rec("vitest-fail.ansi"), "utf8"));
const keep = fail.filter((r) => {
  const t = rowText(r);
  return t.includes("RUN") || t.includes("src/auth.test.ts (12") || t.includes("isExpired >") || t.includes("expected false") || t.includes("Test Files") || /^\s+Tests\s/.test(t);
});
const failRows = [keep[0], [], ...keep.slice(1, -2), [], ...keep.slice(-2)];
const failRow = failRows.findIndex((r) => rowText(r).includes("×"));
const sumRow = failRows.findIndex((r) => /Tests\s+1 failed/.test(rowText(r)));

// ---- one frame track for the film: { t (film ms), lines, bg } ----
const track = [];
const push = (t, lines, bg = "#0f1117") => track.push({ t: Math.round(t), lines, bg });
function seg(from, to, d0, d1) {
  const k = (d1 - d0) / (to - from);
  push(d0, atT(from).lines);
  for (const f of session) if (f.t > from && f.t < to) push(d0 + (f.t - from) * k, f.lines);
}
const read = first(session, "I'll read the test first.");
const edit = first(session, "Edit file?");
const run = first(session, "Run command?");
const pass = first(session, "Tests  12 passed (12)");

for (let i = 0; i <= failRows.length; i++) push(150 + i * 66, Array.from({ length: 30 }, (_, y) => (y < i ? failRows[y] ?? [] : []))); // S1
push(3000, hero.typed.lines); // S2-S3: the real typed screen
seg(read.t - 400, edit.t, 7800, 12000); // S4: it reads
seg(edit.t, edit.t + 10, 12000, 15000); // S5: hold on the approval
seg(edit.t + 2150, run.t, 15000, 16000); // ...Yes, on to the command
seg(run.t, run.t + 700, 16000, 16600); // S6: the command approval
seg(run.t + 1750, pass.t, 16600, 17600); // the real vitest run inside Rylow
seg(pass.t, pass.t + 1400, 17600, 19000); // the pass
push(19000, undo["undo-confirm"].lines); // S7
push(20200, undo.undone.lines);
themeList.forEach((th, i) => push(22000 + i * 500, themes[th.id].lines, th.bg)); // S8, 120 BPM
["free", "local", "key"].forEach((k, i) => push(28000 + i * 667, models[k].lines)); // S8b
track.sort((a, b) => a.t - b.t);
writeFileSync(path.join(assets, "frames.js"), `window.TRACK = ${JSON.stringify(track)};\n`);

// ---- geometry and the camera ----
const W = { left: 304, top: 150, width: 1312, bar: 36, padX: 12, padY: 10, cell: 14, line: 29 };
const rowY = (r) => W.top + W.bar + W.padY + r * W.line + W.line / 2;
const camAt = (s, y, x = 960) => `scale: ${s}, x: ${(s * (960 - x)).toFixed(1)}, y: ${(s * (540 - y)).toFixed(1)}`;
const cam = (t, s, y, x = 960, dur = 0.45, ease = "power3.inOut") =>
  `tl.to("#tr-cam", { ${camAt(s, y, x)}, duration: ${dur}, ease: "${ease}" }, ${t.toFixed(3)});\n      tl.to("#tr-scrim", { opacity: ${s > 1 ? 1 : 0}, duration: ${dur}, ease: "${ease}" }, ${t.toFixed(3)});`;

const editLines = text(atT(edit.t + 5).lines);
const eqRow = editLines.findIndex((l) => l.includes("token.exp <= now"));
const eqCol = editLines[eqRow].indexOf("<=");
const passRow = text(atT(pass.t + 5).lines).findIndex((l) => l.includes("Tests  12 passed"));
const restoredRow = text(undo.undone.lines).findIndex((l) => l.includes("Restored 1 file"));
const beforeEdit = text(atT(edit.t - 50).lines);
const readRow = beforeEdit.findIndex((l) => l.includes("Read src/auth.ts"));
const checkRow = beforeEdit.findIndex((l) => l.includes("The check is exclusive"));

// Words landing in the prompt (hero.typed row 27 holds "│ > fix the failing test in src/auth.ts").
const words = ["fix", "the", "failing", "test", "in", "src/auth.ts"];
const ends = [];
let plen = 0;
for (const w of words) ends.push((plen += (plen ? 1 : 0) + w.length));

// End card geometry: the wordmark (112 x 20 units at 5 px) centred; its dot is the merged swatch.
const WM = { w: 560, h: 100, left: 960 - 280, top: 490 };
const DOT = { x: WM.left + 108 * 5, y: WM.top + 16 * 5, size: 20 };
const SW = { size: 48, gap: 14, top: 515 };
const rowW = themeList.length * SW.size + (themeList.length - 1) * SW.gap;
const swX = (i) => 960 - rowW / 2 + i * (SW.size + SW.gap) + SW.size / 2;

const caps = [
  { id: "a1", at: 1.95, until: 2.95, a: "One failing test.", b: "" },
  { id: "a2", at: 3.15, until: 5.95, a: "Hold Space and say it.", b: "" },
  { id: "a3", at: 8.0, until: 11.85, a: "It reads the code first.", b: "" },
  { id: "a4", at: 12.2, until: 14.9, a: "It shows you the change first.", b: "One character." },
  { id: "a5", at: 16.05, until: 17.5, a: "Commands ask too.", b: "" },
  { id: "a6", at: 17.7, until: 18.9, a: "All green.", b: "" },
  { id: "a7", at: 19.1, until: 21.9, a: "Changed your mind?", b: "/undo puts it back." },
];
const capHtml = caps
  .map((c) => `      <p id="${c.id}" class="cap clip" data-start="${c.at}" data-duration="${(c.until - c.at).toFixed(2)}" data-track-index="3"><span class="w">${c.a}</span>${c.b ? ` <span class="w m">${c.b}</span>` : ""}</p>`)
  .join("\n");
const capTl = caps
  .map((c) => `tl.fromTo("#${c.id} .w", { opacity: 0, filter: "blur(8px)" }, { opacity: 1, filter: "blur(0px)", duration: 0.2, ease: "power4.out", stagger: 0.09 }, ${c.at});
      tl.to("#${c.id} .w", { opacity: 0, filter: "blur(6px)", duration: 0.14, ease: "power2.in" }, ${(c.until - 0.16).toFixed(2)});`)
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
      @font-face { font-family: "Geist"; src: url("assets/fonts/Geist-Regular.woff2") format("woff2"); font-weight: 400; }
      @font-face { font-family: "Geist"; src: url("assets/fonts/Geist-SemiBold.woff2") format("woff2"); font-weight: 600; }
      @font-face { font-family: "Geist Mono"; src: url("assets/fonts/GeistMono-Regular.woff2") format("woff2"); font-weight: 400; }
      @font-face { font-family: "Geist Mono"; src: url("assets/fonts/GeistMono-SemiBold.woff2") format("woff2"); font-weight: 600; }
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body { width: 1920px; height: 1080px; overflow: hidden; background: #09090b; }
      #root { position: relative; width: 1920px; height: 1080px; overflow: hidden; font-family: "Geist", sans-serif; }
      .wall { position: absolute; inset: 0; width: 1920px; height: 1080px; object-fit: cover; }
      #tr-cam { position: absolute; inset: 0; transform-origin: 960px 540px; }
      .win { position: absolute; left: ${W.left}px; top: ${W.top}px; width: ${W.width}px; border-radius: 12px; overflow: hidden; background: #0f1117;
        box-shadow: 0 0 0 1px rgb(255 255 255 / .1), inset 0 1px 0 rgb(255 255 255 / .06), 0 50px 120px -30px rgb(0 0 0 / .75), 0 18px 40px -16px rgb(0 0 0 / .5); }
      .bar { position: relative; height: ${W.bar}px; display: flex; align-items: center; gap: 8px; padding: 0 15px; background: rgb(255 255 255 / .05); box-shadow: inset 0 -1px 0 rgb(0 0 0 / .45); }
      .bar i { width: 13px; height: 13px; border-radius: 50%; display: block; }
      .bar b { position: absolute; inset: 0; display: grid; place-items: center; font: 500 14px/1 "Geist", sans-serif; color: #9aa0b4; }
      #tr-body { position: relative; height: ${30 * W.line + 2 * W.padY}px; overflow: hidden; }
      .term { position: absolute; left: 0; top: 0; width: ${W.width}px; padding: ${W.padY}px ${W.padX}px; color: #e6e8ee;
        --term-size: ${(W.cell / 0.6).toFixed(3)}px; --term-line: ${W.line}px; font-family: "Geist Mono", monospace; }
      .term .term-row { height: ${W.line}px; }
      #tr-mask { position: absolute; top: ${W.padY + 27 * W.line}px; height: ${W.line}px; background: #0f1117; opacity: 0; }
      #tr-mask i { position: absolute; left: 0; top: 0; width: ${W.cell}px; height: ${W.line}px; background: #9d7cff; }
      #tr-wave { position: absolute; left: ${W.padX + 2 * W.cell}px; top: ${W.padY + 23.4 * W.line}px; width: ${86 * W.cell}px; height: ${2.6 * W.line}px; overflow: visible; opacity: 0; }
      #tr-eq { position: absolute; left: ${W.padX + eqCol * W.cell - 3}px; top: ${W.padY + eqRow * W.line}px; width: ${2 * W.cell + 6}px; height: ${W.line}px; border-radius: 4px; box-shadow: 0 0 0 2px #9d7cff; opacity: 0; }
      #tr-scrim { position: absolute; left: 0; right: 0; top: 0; height: 250px; opacity: 0; pointer-events: none;
        background: linear-gradient(rgb(9 9 14 / .94) 0%, rgb(9 9 14 / .86) 52%, rgb(9 9 14 / 0) 100%); }
      .cap, .line { position: absolute; left: ${W.left}px; top: 58px; font: 600 40px/1.1 "Geist", sans-serif; letter-spacing: -0.03em; color: #fafafa; white-space: nowrap; }
      .cap .m, .line .m { color: #8b90a0; }
      .cap .w { display: inline-block; }
      .sw { position: absolute; top: ${SW.top}px; width: ${SW.size}px; height: ${SW.size}px; border-radius: 50%; box-shadow: 0 0 0 1px rgb(255 255 255 / .18); opacity: 0; }
      #tr-word { position: absolute; left: ${WM.left}px; top: ${WM.top}px; width: ${WM.w}px; height: ${WM.h}px; }
      #tr-dot { position: absolute; left: ${DOT.x}px; top: ${DOT.y}px; width: ${DOT.size}px; height: ${DOT.size}px; background: #9d7cff; opacity: 0; }
      #tr-cmd { position: absolute; left: 0; right: 0; top: 650px; text-align: center; font: 400 40px/1 "Geist Mono", monospace; color: #fafafa; }
      #tr-cmd .d { color: #8b90a0; }
      #tr-cmd .v { color: #9d7cff; }
      #tr-note { position: absolute; left: 0; right: 0; top: 1030px; text-align: center; font: 400 15px/1 "Geist", sans-serif; color: rgb(139 144 160 / .55); }
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="main" data-start="0" data-duration="36" data-width="1920" data-height="1080" data-motion-blur="on">
      <img id="tr-wall" class="wall clip" src="assets/wallpaper-night.png" alt="" data-start="0" data-duration="36" data-track-index="0" />
      <div id="tr-cam">
        <div id="tr-win" class="win">
          <div class="bar"><i style="background:#ff5f57"></i><i style="background:#febc2e"></i><i style="background:#28c840"></i><b data-layout-ignore>api — rylow — 92×30</b></div>
          <div id="tr-body">
            <div id="tr-term" class="term term-screen" data-layout-ignore></div>
            <div id="tr-mask"><i></i></div>
            <svg id="tr-wave" viewBox="0 0 ${86 * W.cell} ${2.6 * W.line}" preserveAspectRatio="none"><path id="tr-wave-path" fill="none" stroke="#e6e8ee" stroke-width="3" stroke-linecap="round" d="" /></svg>
            <span id="tr-eq"></span>
          </div>
        </div>
      </div>
      <div id="tr-scrim"></div>
${capHtml}
      <p id="tr-themeline" class="line clip" data-start="22" data-duration="5.95" data-track-index="3">Make it yours. <span class="m" id="tr-theme">${themeList[0].name}</span></p>
      <p id="tr-modelline" class="line clip" data-start="28" data-duration="1.95" data-track-index="3">Any model. <span class="m" id="tr-model">Free.</span></p>
${themeList.map((t, i) => `      <span id="sw${i}" class="sw clip" data-start="30" data-duration="1.7" data-track-index="4" style="left:${swX(i) - SW.size / 2}px;background:linear-gradient(135deg,${t.bg} 0 52%,${t.accent} 52%)"></span>`).join("\n")}
      <div id="tr-end" class="clip" data-start="31.5" data-duration="4.5" data-track-index="5">
        <svg id="tr-word" viewBox="0 0 112 20" shape-rendering="crispEdges"><path fill="#fafafa" d="${LETTERS}"/></svg>
        <span id="tr-dot"></span>
        <p id="tr-cmd"><span class="d">$</span> npx <span class="v">@rylow-ai/cli</span></p>
        <p id="tr-note" data-layout-ignore>Real Rylow interface. Scripted demo model.</p>
      </div>
    </div>
    <script>
      window.__timelines = window.__timelines || {};
      const tl = gsap.timeline({ paused: true });
      const track = window.TRACK;
      const term = RylowTerm.player(document.getElementById("tr-term"), track);
      const win = document.getElementById("tr-win");
      // The screen and its ground are a pure function of film time.
      const clock = { ms: 0 };
      tl.fromTo(clock, { ms: 0 }, { ms: 30000, duration: 30, ease: "none", onUpdate: () => {
        term.at(clock.ms);
        let bg = "#0f1117";
        for (const f of track) { if (f.t > clock.ms) break; bg = f.bg; }
        win.style.background = bg;
      } }, 0);

      // S1: open close on the failing run, then punch to the summary.
      tl.set("#tr-cam", { ${camAt(1.9, rowY(failRow), 760)} }, 0);
      tl.set("#tr-scrim", { opacity: 1 }, 0);
      ${cam(1.75, 2.15, rowY(sumRow), 760, 0.4)}
      // S2: the prompt, close; the wave rises and the words land one by one.
      tl.set("#tr-cam", { ${camAt(1.8, rowY(23), 760)} }, 3.0);
      tl.set("#tr-mask", { opacity: 1, left: ${W.padX + 4 * W.cell}, width: ${(plen + 1) * W.cell} }, 3.0);
      ${ends.map((e, i) => `tl.set("#tr-mask", { left: ${W.padX + (4 + e) * W.cell}, width: ${(plen - e + 1) * W.cell} }, ${(3.7 + i * 0.26).toFixed(2)});`).join("\n      ")}
      tl.set("#tr-mask", { opacity: 0 }, 6.0);
      const wave = { a: 0 };
      const wavePath = document.getElementById("tr-wave-path");
      const Wd = ${86 * W.cell};
      const Hd = ${2.6 * W.line};
      // The CLI's own wave: one Gaussian bump; speaking lifts it. Deterministic in film time.
      const drawWave = () => {
        const t = tl.time();
        const speak = t > 3.55 && t < 5.45 ? 0.55 + 0.4 * Math.abs(Math.sin(t * 9.3)) * (0.6 + 0.4 * Math.sin(t * 2.1)) : 0.4;
        const amp = wave.a * speak;
        const c = Wd * (0.5 + 0.02 * Math.sin(t * 0.7));
        const sg = Wd * 0.11 * (1 + 0.15 * speak);
        let d = "";
        for (let i = 0; i <= 120; i++) {
          const x = (i / 120) * Wd;
          const y = Hd - 3 - amp * (Hd - 6) * Math.exp(-((x - c) ** 2) / (2 * sg * sg));
          d += (i ? "L" : "M") + x.toFixed(1) + " " + y.toFixed(1);
        }
        wavePath.setAttribute("d", d);
      };
      tl.set("#tr-wave", { opacity: 1 }, 3.05);
      tl.fromTo(wave, { a: 0 }, { a: 1, duration: 0.42, ease: "back.out(1.3)", onUpdate: drawWave }, 3.1);
      tl.to(wave, { a: 1, duration: 1.8, ease: "none", onUpdate: drawWave }, 3.55);
      tl.to(wave, { a: 0, duration: 0.25, ease: "power2.inOut", onUpdate: drawWave }, 5.5);
      tl.to("#tr-wave", { opacity: 0, duration: 0.2, ease: "power2.in" }, 5.8);
      // S3: pull back to the whole window.
      ${cam(6.05, 1, 540, 960, 0.7, "power2.inOut")}
      // S4: it reads.
      ${cam(8.0, 1.55, rowY(readRow), 760)}
      ${cam(10.3, 1.55, rowY(checkRow), 760)}
      // S5: the change, its one character marked.
      ${cam(12.05, 2.0, rowY(eqRow + 1), 740)}
      tl.fromTo("#tr-eq", { opacity: 0, scale: 1.25 }, { opacity: 1, scale: 1, duration: 0.3, ease: "expo.out" }, 12.75);
      tl.to("#tr-eq", { opacity: 0, duration: 0.2 }, 14.85);
      ${cam(14.95, 1, 540, 960, 0.5, "power2.inOut")}
      // S6: the command, then the pass.
      ${cam(17.6, 2.0, rowY(passRow), 760)}
      // S7: /undo.
      ${cam(18.95, 1.7, rowY(restoredRow), 760)}
      // S8: twelve themes on the beat, then the models.
      ${cam(21.85, 1, 540, 960, 0.35, "power2.inOut")}
      ${themeList.map((t, i) => `tl.set("#tr-theme", { textContent: ${JSON.stringify(t.name)} }, ${(22 + i * 0.5).toFixed(2)});`).join("\n      ")}
      tl.fromTo("#tr-themeline", { opacity: 0, filter: "blur(8px)" }, { opacity: 1, filter: "blur(0px)", duration: 0.2, ease: "power4.out" }, 22.0);
      ${themeList.map((_, i) => `tl.fromTo("#tr-win", { scale: 1.03 }, { scale: 1, duration: 0.25, ease: "expo.out", immediateRender: false }, ${(22 + i * 0.5).toFixed(2)});`).join("\n      ")}
      ${cam(28.0, 2.0, rowY(21), 1180, 0.35)}
      ${["Free.", "Local.", "Your key."].map((m, i) => `tl.set("#tr-model", { textContent: ${JSON.stringify(m)} }, ${(28 + i * 0.667).toFixed(3)});`).join("\n      ")}
      tl.fromTo("#tr-modelline", { opacity: 0, filter: "blur(8px)" }, { opacity: 1, filter: "blur(0px)", duration: 0.2, ease: "power4.out" }, 28.0);
      // S9: the window leaves; the swatches line up, then slide into one violet dot.
      tl.to("#tr-cam", { scale: 0.9, opacity: 0, filter: "blur(14px)", duration: 0.35, ease: "power3.in" }, 29.95);
      tl.to("#tr-scrim", { opacity: 0, duration: 0.3 }, 29.95);
      ${themeList.map((_, i) => `tl.fromTo("#sw${i}", { opacity: 0, scale: 0.6 }, { opacity: 1, scale: 1, duration: 0.35, ease: "expo.out" }, ${(30.1 + i * 0.04).toFixed(2)});
      tl.to("#sw${i}", { x: ${(DOT.x + DOT.size / 2 - swX(i)).toFixed(1)}, y: ${(DOT.y + DOT.size / 2 - (SW.top + SW.size / 2)).toFixed(1)}, scale: ${(DOT.size / SW.size).toFixed(3)}, borderRadius: "0%", duration: 0.55, ease: "power3.inOut" }, 31.0);`).join("\n      ")}
      tl.to(".sw", { opacity: 0, duration: 0.1 }, 31.55);
      tl.fromTo("#tr-dot", { opacity: 0 }, { opacity: 1, duration: 0.08 }, 31.5);
      // S10: the wordmark prints out to its dot, then the command holds.
      tl.fromTo("#tr-word", { clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 3.6% 0 0)", duration: 0.5, ease: "none" }, 31.75);
      tl.fromTo("#tr-cmd", { opacity: 0, filter: "blur(8px)" }, { opacity: 1, filter: "blur(0px)", duration: 0.2, ease: "power4.out" }, 32.7);
      tl.fromTo("#tr-note", { opacity: 0 }, { opacity: 1, duration: 0.3, ease: "power2.out" }, 33.0);
      ${capTl}
      window.__timelines["main"] = tl;
    </script>
  </body>
</html>
`;
writeFileSync(path.join(here, "trailer", "index.html"), html);
console.log(`trailer: 36 s; rows fail ${failRow} sum ${sumRow} eq ${eqRow}:${eqCol} pass ${passRow} restored ${restoredRow} read ${readRow} check ${checkRow}`);
