import { LETTERS } from "@/components/brand/logo";
import type { Palette } from "./backdrop";

/** Pointer in CSS pixels; `clicks` is a queue the painter consumes. */
export type HeroPointer = { x: number; y: number; on: boolean; clicks: { x: number; y: number }[] };
export type HeroFrame = (t: number) => void;
export type HeroPainter = (ctx: CanvasRenderingContext2D, w: number, h: number, p: Palette, ptr: HeroPointer) => HeroFrame;

const rgba = (c: [number, number, number], a: number) => `rgba(${c[0]},${c[1]},${c[2]},${Math.max(0, Math.min(1, a)).toFixed(3)})`;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The R of the mark as 4 x 5 cells, from the logo's own path data.
const R_CELLS = [...LETTERS.matchAll(/M(\d+) (\d+)h(\d+)v(\d+)/g)]
  .flatMap(([, x, y, w]) => Array.from({ length: Number(w) / 4 }, (_, k) => ({ x: (Number(x) + k * 4) / 4, y: Number(y) / 4 })))
  .filter((c) => c.x < 4);

/**
 * 1. Agent grid. The quiet pixel grid, walked by a few violet agents: each moves cell by cell and
 * leaves a fading trail, pauses now and then (its head blinks, like a cursor while it reads), and
 * one of them follows the pointer. A click sends the nearest agent there; when it arrives it
 * builds a small R. of lit pixels, which fades back into the grid.
 */
export const agentGrid: HeroPainter = (ctx, w, h, p, ptr) => {
  const gap = w < 640 ? 20 : 24;
  const cols = Math.floor(w / gap) + 1;
  const rows = Math.floor(h / gap) + 1;
  const ox = (w - (cols - 1) * gap) / 2;
  const oy = (h - (rows - 1) * gap) / 2;
  const n = cols * rows;
  const trail = new Float32Array(n);
  const built = new Float32Array(n);
  const r = rng(3);
  const base = p.dark ? 0.06 : 0.055;
  type Agent = { c: number; r: number; dc: number; dr: number; next: number; pause: number; target: { c: number; r: number } | null; build: boolean };
  const agents: Agent[] = Array.from({ length: w < 640 ? 2 : 3 }, (_, i) => ({
    c: Math.floor(cols * (0.25 + 0.25 * i)),
    r: Math.floor(rows * (0.3 + 0.2 * (i % 2))),
    dc: i % 2 ? 1 : 0,
    dr: i % 2 ? 0 : 1,
    next: 0,
    pause: 0,
    target: null,
    build: false,
  }));
  const cellOf = (x: number, y: number) => ({
    c: Math.max(0, Math.min(cols - 1, Math.round((x - ox) / gap))),
    r: Math.max(0, Math.min(rows - 1, Math.round((y - oy) / gap))),
  });
  const stampR = (c0: number, r0: number) => {
    for (const cell of [...R_CELLS, { x: 5, y: 4 }]) {
      const c = c0 + cell.x - 2;
      const rr = r0 + cell.y - 4;
      if (c >= 0 && c < cols && rr >= 0 && rr < rows) built[rr * cols + c] = cell.x === 5 ? 2 : 1;
    }
  };
  let last = -1;
  return (t) => {
    const ts = t / 1000;
    const dt = last < 0 ? 0.016 : Math.min(0.1, ts - last);
    last = ts;
    for (const k of ptr.clicks.splice(0)) {
      const target = cellOf(k.x, k.y);
      let best = agents[0];
      for (const a of agents) if (Math.abs(a.c - target.c) + Math.abs(a.r - target.r) < Math.abs(best.c - target.c) + Math.abs(best.r - target.r)) best = a;
      best.target = target;
      best.build = true;
      best.pause = 0;
    }
    // The first agent drifts toward the pointer while it is over the page.
    if (ptr.on && !agents[0].build) agents[0].target = cellOf(ptr.x, ptr.y);
    else if (!agents[0].build) agents[0].target = null;

    for (const a of agents) {
      if (ts < a.next) continue;
      a.next = ts + (a.build ? 0.045 : 0.085);
      if (a.pause > ts) continue;
      if (a.target) {
        const dc = Math.sign(a.target.c - a.c);
        const dr = Math.sign(a.target.r - a.r);
        if (!dc && !dr) {
          if (a.build) stampR(a.c, a.r);
          a.target = null;
          a.build = false;
          a.pause = ts + 0.6;
          continue;
        }
        // Manhattan steps, long axis first, like a cursor moving through cells.
        if (dc && (!dr || Math.abs(a.target.c - a.c) >= Math.abs(a.target.r - a.r))) {
          a.dc = dc;
          a.dr = 0;
        } else {
          a.dc = 0;
          a.dr = dr;
        }
      } else {
        if (r() < 0.025) {
          a.pause = ts + 0.5 + r() * 0.9;
          continue;
        }
        if (r() < 0.18) [a.dc, a.dr] = r() < 0.5 ? [a.dr, -a.dc] : [-a.dr, a.dc];
      }
      let nc = a.c + a.dc;
      let nr = a.r + a.dr;
      if (nc < 0 || nc >= cols) {
        a.dc = -a.dc;
        nc = a.c + a.dc;
      }
      if (nr < 0 || nr >= rows) {
        a.dr = -a.dr;
        nr = a.r + a.dr;
      }
      a.c = nc;
      a.r = nr;
      trail[a.r * cols + a.c] = 1;
    }

    ctx.clearRect(0, 0, w, h);
    const fadeT = Math.exp(-dt / 0.9);
    const fadeB = Math.exp(-dt / 3.2);
    for (let i = 0; i < n; i++) {
      trail[i] *= fadeT;
      if (built[i] > 0.001) built[i] *= fadeB;
      const x = ox + (i % cols) * gap;
      const y = oy + Math.floor(i / cols) * gap;
      const tr = trail[i];
      const b = built[i];
      if (b > 0.02) {
        const v = b > 1.001 ? b - 1 : b;
        const size = 1.6 + 2.2 * Math.min(1, v * 1.5);
        ctx.fillStyle = b > 1.001 ? rgba(p.violet, 0.2 + v) : rgba(p.ink, base + v * 0.75);
        ctx.fillRect(x - size / 2, y - size / 2, size, size);
        continue;
      }
      const a = base + tr * 0.55;
      const size = 1.6 + tr * 1.2;
      ctx.fillStyle = rgba(p.ink, a);
      ctx.fillRect(x - size / 2, y - size / 2, size, size);
    }
    for (const a of agents) {
      const x = ox + a.c * gap;
      const y = oy + a.r * gap;
      const on = a.pause > ts ? Math.floor(ts * 4) % 2 === 0 : true;
      if (!on) continue;
      ctx.fillStyle = rgba(p.violet, 1);
      ctx.fillRect(x - 3, y - 3, 6, 6);
    }
  };
};

/** Turns a line of text into pixel cells by drawing it small in the site's mono face. */
function textCells(text: string, cellH: number): { cells: Uint8Array; w: number; h: number } {
  const c = document.createElement("canvas");
  const g = c.getContext("2d", { willReadFrequently: true });
  if (!g) return { cells: new Uint8Array(0), w: 0, h: 0 };
  const font = getComputedStyle(document.body).fontFamily || "monospace";
  g.font = `600 ${cellH}px ${font}`;
  const w = Math.ceil(g.measureText(text).width) + 2;
  const h = Math.ceil(cellH * 1.3);
  c.width = w;
  c.height = h;
  g.font = `600 ${cellH}px ${font}`;
  g.textBaseline = "top";
  g.fillStyle = "#000";
  g.fillText(text, 1, 1);
  const d = g.getImageData(0, 0, w, h).data;
  const cells = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) cells[i] = d[i * 4 + 3] > 110 ? 1 : 0;
  return { cells, w, h };
}

const PROMPTS = [
  "fix the failing test in src/auth.ts",
  "add tests for src/utils.ts",
  "why is the build slow?",
  "rename userId to accountId everywhere",
  "explain what this repo does",
  "/undo",
];

/**
 * 2. Prompt matrix. Real prompts are typed into the background grid as large, faint dot-matrix
 * lines: each character lights its pixels as it is typed (bright, then settling), a violet block
 * caret leads, and finished lines scroll up and fade, like the terminal history.
 */
export const promptMatrix: HeroPainter = (ctx, w, h, p, ptr) => {
  const small = w < 640;
  const gap = small ? 5 : 6;
  const cellH = small ? 8 : 9;
  const cols = Math.floor(w / gap) + 1;
  const rows = Math.floor(h / gap) + 1;
  const lineH = Math.ceil(cellH * 1.3) + 3;
  const left = small ? 2 : Math.round(cols * 0.08);
  // Lines sit just above the session window's top edge (which covers the lower screen).
  const bottom = Math.floor(rows * 0.55);
  const lines = PROMPTS.map((s) => textCells(`> ${s}`, cellH));
  const charX = (line: number, k: number) => {
    // Pixel x where character k of a line starts (proportional to measured width).
    const L = lines[line];
    const total = PROMPTS[line].length + 2;
    return Math.round((L.w / total) * k);
  };
  const CHAR_MS = 55;
  const HOLD_MS = 1600;
  const lineDur = (i: number) => (PROMPTS[i].length + 2) * CHAR_MS + HOLD_MS;
  const cycle = PROMPTS.reduce((s, _, i) => s + lineDur(i), 0);
  const lit = new Float32Array(cols * rows);
  return (t) => {
    // Which line is typing, and how far.
    let tt = t % (cycle * 100);
    let idx = 0;
    let typed = 0;
    let shown = 0;
    let rounds = Math.floor(tt / cycle);
    tt -= rounds * cycle;
    for (let i = 0; i < PROMPTS.length; i++) {
      if (tt < lineDur(i)) {
        idx = i;
        typed = Math.min(PROMPTS[i].length + 2, Math.floor(tt / CHAR_MS));
        break;
      }
      tt -= lineDur(i);
    }
    shown = rounds * PROMPTS.length + idx;
    lit.fill(0);
    // The current line at the bottom, the previous three above it, older ones dimmer.
    for (let back = 0; back < 4; back++) {
      const k = shown - back;
      if (k < 0) break;
      const li = ((k % PROMPTS.length) + PROMPTS.length) % PROMPTS.length;
      const L = lines[li];
      const upto = back === 0 ? charX(li, typed) : L.w;
      const row0 = bottom - (back + 1) * lineH;
      const fade = [1, 0.55, 0.3, 0.14][back];
      for (let y = 0; y < L.h; y++) {
        const rr = row0 + y;
        if (rr < 0 || rr >= rows) continue;
        for (let x = 0; x < Math.min(upto, L.w); x++) {
          if (!L.cells[y * L.w + x]) continue;
          const cc = left + x;
          if (cc >= cols) break;
          // The newest characters are brightest for a moment.
          const fresh = back === 0 ? clamp01(1 - (upto - x) / (gap * 2.2)) : 0;
          lit[rr * cols + cc] = Math.max(lit[rr * cols + cc], fade * (0.55 + 0.45 * fresh));
        }
      }
    }
    ctx.clearRect(0, 0, w, h);
    const base = p.dark ? 0.045 : 0.04;
    for (let rr = 0; rr < rows; rr++) {
      for (let cc = 0; cc < cols; cc++) {
        const x = cc * gap;
        const y = rr * gap;
        let lens = 0;
        if (ptr.on) {
          const d = Math.hypot(x - ptr.x, y - ptr.y);
          if (d < 140) lens = (1 - d / 140) ** 2;
        }
        const v = lit[rr * cols + cc];
        const a = base + v * (p.dark ? 0.32 : 0.28) + lens * 0.2;
        const size = v > 0 ? 2.4 : 1.4;
        ctx.fillStyle = lens > 0.3 && v > 0 ? rgba(p.violet, a + 0.2) : rgba(p.ink, a);
        ctx.fillRect(x - size / 2, y - size / 2, size, size);
      }
    }
    // The caret: a violet block right after the typed text, the height of a line of capitals,
    // blinking while the line holds.
    const cx = (left + charX(idx, typed) + 1) * gap;
    const cy = (bottom - lineH + 1) * gap;
    const blink = typed >= PROMPTS[idx].length + 2 ? Math.floor(t / 450) % 2 === 0 : true;
    if (blink) {
      ctx.fillStyle = rgba(p.violet, 0.85);
      ctx.fillRect(cx, cy, Math.round(cellH * 0.55) * gap, Math.round(cellH * 0.8) * gap);
    }
  };
};

// Real files from Rylow's own repository, grouped by package.
const REPO: Record<string, string[]> = {
  cli: ["interactive/app.ts", "interactive/motion.ts", "interactive/stream-pacer.ts", "runtime/bootstrap.ts", "commands/acp.ts", "headless/runner.ts", "interactive/reducer.ts"],
  core: ["loop/agent-runner.ts", "loop/profile.ts", "loop/conversational.ts", "context/repo-map.ts", "context/system-prompt.ts", "orchestrator/orchestrator.ts"],
  ai: ["codecs/openai-chat.ts", "local-detect.ts", "catalog/catalog.ts", "auth/file-store.ts", "openrouter-free.ts"],
  tui: ["renderer/adapter-pitui.ts", "components/autocomplete.ts", "theme/resolver.ts", "motion/clock.ts"],
  sandbox: ["path-jail.ts", "redact.ts", "classifier/index.ts", "untrusted.ts"],
  tools: ["edit.ts", "shell.ts", "grep.ts", "read.ts"],
  voice: ["engine.ts", "dev-words.ts"],
};
const LINKS: [string, string][] = [
  ["cli", "core"], ["cli", "tui"], ["core", "ai"], ["core", "tools"], ["tools", "sandbox"], ["cli", "voice"], ["core", "sandbox"],
];

/**
 * 3. Repo map. A hairline map of Rylow's own source: files as small nodes clustered by package,
 * imports as lines. A violet pulse travels the links, reading the repo, and a file's name appears
 * where it lands; the pointer brightens nearby files and shows their names.
 */
export const repoMap: HeroPainter = (ctx, w, h, p, ptr) => {
  const r = rng(21);
  const small = w < 640;
  type Node = { x: number; y: number; ph: number; name: string; pkg: string; hot: number };
  const nodes: Node[] = [];
  const pkgs = Object.keys(REPO);
  const centers: Record<string, [number, number]> = {};
  pkgs.forEach((k, i) => {
    // Packages spread across the lower two thirds, staggered.
    const fx = small ? 0.15 + (i % 3) * 0.35 : 0.08 + (i / (pkgs.length - 1)) * 0.84;
    // Above the session window's top edge, around and behind the hero text.
    const fy = small ? 0.5 + Math.floor(i / 3) * 0.12 : 0.2 + (i % 2 ? 0.2 : 0.02) + r() * 0.06;
    centers[k] = [fx * w, fy * h];
  });
  for (const k of pkgs) {
    const [cx, cy] = centers[k];
    for (const f of REPO[k]) {
      const a = r() * Math.PI * 2;
      const rad = (small ? 26 : 46) + r() * (small ? 30 : 60);
      nodes.push({ x: cx + Math.cos(a) * rad, y: cy + Math.sin(a) * rad * 0.7, ph: r() * 6.28, name: `${k}/${f}`, pkg: k, hot: 0 });
    }
    // Unnamed files fill each package out.
    for (let j = 0; j < (small ? 3 : 7); j++) {
      const a = r() * Math.PI * 2;
      const rad = 20 + r() * (small ? 50 : 95);
      nodes.push({ x: cx + Math.cos(a) * rad, y: cy + Math.sin(a) * rad * 0.7, ph: r() * 6.28, name: "", pkg: k, hot: 0 });
    }
  }
  const edges: [number, number][] = [];
  nodes.forEach((nd, i) => {
    const same = nodes.map((m, j) => ({ j, d: m.pkg === nd.pkg && j !== i ? Math.hypot(m.x - nd.x, m.y - nd.y) : 1e9 })).sort((a, b) => a.d - b.d);
    for (const s of same.slice(0, 2)) if (s.j > i) edges.push([i, s.j]);
  });
  for (const [a, b] of LINKS) {
    const A = nodes.filter((m) => m.pkg === a && m.name);
    const B = nodes.filter((m) => m.pkg === b && m.name);
    for (let k = 0; k < 2; k++) edges.push([nodes.indexOf(A[Math.floor(r() * A.length)]), nodes.indexOf(B[Math.floor(r() * B.length)])]);
  }
  const adj = nodes.map((_, i) => edges.flatMap(([a, b]) => (a === i ? [b] : b === i ? [a] : [])));
  const pulse = { from: 0, to: adj[0][0] ?? 1, t0: 0, dur: 0.7 };
  const font = getComputedStyle(document.body).fontFamily || "monospace";
  let last = -1;
  const pos = (n: Node, ts: number) => [n.x + Math.sin(ts * 0.25 + n.ph) * 5, n.y + Math.cos(ts * 0.2 + n.ph) * 4];
  return (t) => {
    const ts = t / 1000;
    const dt = last < 0 ? 0.016 : Math.min(0.1, ts - last);
    last = ts;
    if (ts - pulse.t0 > pulse.dur) {
      nodes[pulse.to].hot = 1;
      const next = adj[pulse.to].filter((j) => j !== pulse.from);
      const choices = next.length ? next : adj[pulse.to];
      // Prefer named files so the readout says something.
      const named = choices.filter((j) => nodes[j].name);
      const pick = (named.length && r() < 0.7 ? named : choices)[Math.floor(r() * (named.length && r() < 0.7 ? named.length : choices.length))];
      pulse.from = pulse.to;
      pulse.to = pick ?? 0;
      pulse.t0 = ts;
      pulse.dur = 0.45 + r() * 0.5;
    }
    ctx.clearRect(0, 0, w, h);
    ctx.lineWidth = 1;
    const P = nodes.map((n) => pos(n, ts));
    for (const [a, b] of edges) {
      ctx.strokeStyle = rgba(p.ink, p.dark ? 0.07 : 0.08);
      ctx.beginPath();
      ctx.moveTo(P[a][0], P[a][1]);
      ctx.lineTo(P[b][0], P[b][1]);
      ctx.stroke();
    }
    // The pulse: a violet segment of light along the current link.
    const u = clamp01((ts - pulse.t0) / pulse.dur);
    const [ax, ay] = P[pulse.from];
    const [bx, by] = P[pulse.to];
    const e = u < 0.5 ? 2 * u * u : 1 - (-2 * u + 2) ** 2 / 2;
    const hx = ax + (bx - ax) * e;
    const hy = ay + (by - ay) * e;
    const tx = ax + (bx - ax) * Math.max(0, e - 0.35);
    const ty = ay + (by - ay) * Math.max(0, e - 0.35);
    ctx.strokeStyle = rgba(p.violet, 0.9);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(tx, ty);
    ctx.lineTo(hx, hy);
    ctx.stroke();
    ctx.fillStyle = rgba(p.violet, 1);
    ctx.fillRect(hx - 2.5, hy - 2.5, 5, 5);

    ctx.font = `11px ${font}`;
    ctx.textBaseline = "middle";
    nodes.forEach((n, i) => {
      n.hot *= Math.exp(-dt / 1.6);
      const [x, y] = P[i];
      let near = 0;
      if (ptr.on) {
        const d = Math.hypot(x - ptr.x, y - ptr.y);
        if (d < 110) near = (1 - d / 110) ** 1.5;
      }
      const glow = Math.max(n.hot, near);
      const s = (n.name ? 3.2 : 2.2) + glow * 1.6;
      ctx.fillStyle = n.hot > 0.5 ? rgba(p.violet, 0.5 + n.hot * 0.5) : rgba(p.ink, (n.name ? 0.22 : 0.12) + glow * 0.5);
      ctx.fillRect(x - s / 2, y - s / 2, s, s);
      const inCopy = Math.abs(x - w / 2) < Math.min(500, w / 2 - 40) && y > h * 0.12 && y < h * 0.56;
      if (n.name && glow > 0.08 && !inCopy) {
        ctx.fillStyle = rgba(p.ink, glow * 0.75);
        ctx.fillText(n.name, x + 8, y);
      }
    });
  };
};

export const HERO_PAINTERS = { agents: agentGrid, prompts: promptMatrix, repo: repoMap };
export type HeroPainterId = keyof typeof HERO_PAINTERS;
