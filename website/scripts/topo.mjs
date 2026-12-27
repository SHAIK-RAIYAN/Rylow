// Generates public/patterns/topo.svg: a topographic contour field used as the page's background
// pattern (owner: "background pattern", "no background grid"). Marching squares over a smooth
// field, segments joined into polylines and simplified, so the file stays small.
// Usage: node scripts/topo.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const W = 1600;
const H = 1000;
const STEP = 5; // sample spacing in px
const LEVELS = 34;

// Deterministic smooth field: a few soft hills and valleys plus a gentle sine swell.
const hills = [
  [0.14, 0.28, 0.2, 1],
  [0.58, 0.18, 0.16, 0.8],
  [0.86, 0.72, 0.22, 1.1],
  [0.34, 0.8, 0.18, -0.8],
  [0.52, 0.52, 0.12, 0.45],
  [0.06, 0.9, 0.14, 0.6],
  [0.96, 0.1, 0.12, -0.6],
  [0.72, 0.42, 0.1, -0.4],
  [0.26, 0.55, 0.09, 0.35],
  [0.44, 0.08, 0.1, -0.35],
];
function field(x, y) {
  const u = x / W;
  const v = y / H;
  let f = 0.12 * Math.sin(u * 5.1 + v * 2.3) + 0.08 * Math.sin(v * 7.3 - u * 3.1);
  for (const [cx, cy, s, a] of hills) {
    const dx = (u - cx) * 1.6;
    const dy = v - cy;
    f += a * Math.exp(-(dx * dx + dy * dy) / (2 * s * s));
  }
  return f;
}

const cols = Math.floor(W / STEP) + 1;
const rows = Math.floor(H / STEP) + 1;
const grid = new Float64Array(cols * rows);
let min = Infinity;
let max = -Infinity;
for (let j = 0; j < rows; j++) {
  for (let i = 0; i < cols; i++) {
    const val = field(i * STEP, j * STEP);
    grid[j * cols + i] = val;
    if (val < min) min = val;
    if (val > max) max = val;
  }
}

const key = (p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`;
const lerp = (a, b, t) => a + (b - a) * t;

function contours(level) {
  const segs = [];
  for (let j = 0; j < rows - 1; j++) {
    for (let i = 0; i < cols - 1; i++) {
      const a = grid[j * cols + i];
      const b = grid[j * cols + i + 1];
      const c = grid[(j + 1) * cols + i + 1];
      const d = grid[(j + 1) * cols + i];
      const x = i * STEP;
      const y = j * STEP;
      const pts = [];
      const edge = (v0, v1, p0, p1) => {
        if (v0 < level !== v1 < level) {
          const t = (level - v0) / (v1 - v0);
          pts.push([lerp(p0[0], p1[0], t), lerp(p0[1], p1[1], t)]);
        }
      };
      edge(a, b, [x, y], [x + STEP, y]);
      edge(b, c, [x + STEP, y], [x + STEP, y + STEP]);
      edge(c, d, [x + STEP, y + STEP], [x, y + STEP]);
      edge(d, a, [x, y + STEP], [x, y]);
      if (pts.length === 2) segs.push(pts);
      else if (pts.length === 4) {
        segs.push([pts[0], pts[1]]);
        segs.push([pts[2], pts[3]]);
      }
    }
  }
  // Join segments that share endpoints into polylines.
  const byEnd = new Map();
  for (const s of segs) {
    for (const p of s) {
      const k = key(p);
      if (!byEnd.has(k)) byEnd.set(k, []);
      byEnd.get(k).push(s);
    }
  }
  const used = new Set();
  const lines = [];
  for (const s of segs) {
    if (used.has(s)) continue;
    used.add(s);
    const line = [s[0], s[1]];
    for (const dir of [1, -1]) {
      for (;;) {
        const tip = dir === 1 ? line[line.length - 1] : line[0];
        const next = (byEnd.get(key(tip)) ?? []).find((t) => !used.has(t));
        if (!next) break;
        used.add(next);
        const other = key(next[0]) === key(tip) ? next[1] : next[0];
        if (dir === 1) line.push(other);
        else line.unshift(other);
      }
    }
    if (line.length > 6) lines.push(simplify(line, 0.45));
  }
  return lines;
}

// Ramer-Douglas-Peucker.
function simplify(pts, eps) {
  if (pts.length < 3) return pts;
  const [ax, ay] = pts[0];
  const [bx, by] = pts[pts.length - 1];
  let idx = 0;
  let dmax = 0;
  const len = Math.hypot(bx - ax, by - ay) || 1;
  for (let i = 1; i < pts.length - 1; i++) {
    const [px, py] = pts[i];
    const dist = Math.abs((by - ay) * px - (bx - ax) * py + bx * ay - by * ax) / len;
    if (dist > dmax) {
      dmax = dist;
      idx = i;
    }
  }
  if (dmax <= eps) return [pts[0], pts[pts.length - 1]];
  return [...simplify(pts.slice(0, idx + 1), eps).slice(0, -1), ...simplify(pts.slice(idx), eps)];
}

let d = "";
for (let l = 1; l < LEVELS; l++) {
  const level = min + ((max - min) * l) / LEVELS;
  for (const line of contours(level)) {
    d += `M${line.map((p) => `${Math.round(p[0])} ${Math.round(p[1])}`).join("L")}`;
  }
}

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice"><path d="${d}" fill="none" stroke="#000" stroke-width="1" vector-effect="non-scaling-stroke" stroke-linejoin="round"/></svg>\n`;
const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../public/patterns/topo.svg");
mkdirSync(path.dirname(out), { recursive: true });
writeFileSync(out, svg);
console.log(`wrote ${out} (${(svg.length / 1024).toFixed(1)} KB)`);
