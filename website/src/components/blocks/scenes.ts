import { LETTERS } from "@/components/brand/logo";
import type { BlockSet } from "./engine";

// A seeded random so the field is the same on every visit (and between server and client).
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

/**
 * The hero: a calm sea of blocks receding to the horizon. Blocks fall in from the sky, the
 * nearest first, so the field is built in front of you; undoing sends them back up.
 */
export function seaScene(small: boolean): BlockSet {
  const cols = small ? 30 : 64;
  const rows = small ? 22 : 30;
  // The R. mark rises out of the sea: each of its 4 x 5 cells is 2 x 2 x 2 blocks, plus the dot.
  // Phones have no room beside the headline for it: the sea alone.
  const mark = small ? [] : markCells();
  const markBlocks = mark.length * 8;
  const count = cols * rows + markBlocks;
  const from = new Float32Array(count * 3);
  const to = new Float32Array(count * 3);
  const meta = new Float32Array(count * 2);
  const r = rng(7);
  const maxD = Math.hypot(cols / 2, rows);
  for (let z = 0; z < rows; z++) {
    for (let x = 0; x < cols; x++) {
      const i = z * cols + x;
      const tx = x - (cols - 1) / 2;
      const tz = -z * 1.0 + 4;
      to.set([tx, 0, tz], i * 3);
      from.set([tx * 1.15 + (r() - 0.5) * 6, 16 + r() * 14, tz - 4 - r() * 10], i * 3);
      // The build ripples out from the front centre, with a little noise so it is not a ring.
      const d = Math.hypot(tx, z) / maxD;
      // The sea is built first (seeds 0..0.7); the mark rises after it.
      meta.set([Math.min(0.7, d * 0.55 + r() * 0.15), 0], i * 2);
    }
  }
  // The mark stands back and to the right of the text, on the sea.
  const [mx, mz] = small ? [-4, -40] : [14, -58];
  let i = cols * rows;
  for (const c of mark) {
    for (let k = 0; k < 8; k++) {
      const bx = mx + c.x * 2 + (k & 1);
      const by = (4 - c.y) * 2 + ((k >> 1) & 1) + (small ? 0.6 : 1.2);
      const bz = mz - ((k >> 2) & 1);
      to.set([bx, by, bz], i * 3);
      from.set([bx + (r() - 0.5) * 4, by - 6 - r() * 4, bz + (r() - 0.5) * 3], i * 3);
      // Bottom rows first, so the mark grows upward; the dot lands last.
      const seed = c.dot ? 0.99 : 0.72 + (1 - by / 11) * 0.02 + (by / 11) * 0.2 + r() * 0.04;
      meta.set([Math.min(0.99, seed), c.dot ? 1 : 2], i * 2);
      i++;
    }
  }
  return {
    count,
    from,
    to,
    meta,
    size: 0.56,
    lift: 1.5,
    swell: 0.7,
    blink: 0.1,
    // Phones: the horizon sits lower so the sea stays under the text.
    camera: small ? { eye: [0, 5, 13], target: [0, 3.6, -6], fov: 34 } : { eye: [0, 5, 13], target: [0, 2.2, -6], fov: 32 },
  };
}

/** The R of the mark (the first 4 x 5 cells of the wordmark) and the violet dot beside it. */
function markCells(): { x: number; y: number; dot?: boolean }[] {
  return [...CELLS.filter((c) => c.x < 4), { x: 4.5, y: 4, dot: true }];
}

// The wordmark's pixels, from the same path data the logo draws: 28 x 5 cells of 4 units.
const CELLS = [...LETTERS.matchAll(/M(\d+) (\d+)h(\d+)v(\d+)/g)].flatMap(([, x, y, w]) =>
  Array.from({ length: Number(w) / 4 }, (_, k) => ({ x: (Number(x) + k * 4) / 4, y: Number(y) / 4 })),
);

/**
 * The close: RYLOW. built as voxels, two blocks deep, the violet dot last. Blocks gather from a
 * loose cloud, left to right like the CLI printing its banner; scrolling back takes it apart.
 */
export function wordmarkScene(): BlockSet {
  const cells = [...CELLS, { x: 27, y: 4, dot: true }];
  const depth = 2;
  const count = cells.length * depth;
  const from = new Float32Array(count * 3);
  const to = new Float32Array(count * 3);
  const meta = new Float32Array(count * 2);
  const r = rng(11);
  let i = 0;
  for (const c of cells) {
    for (let d = 0; d < depth; d++) {
      const tx = c.x - 13.5;
      const ty = 2 - c.y;
      const tz = -d;
      to.set([tx, ty, tz], i * 3);
      const a = r() * Math.PI * 2;
      const rad = 10 + r() * 14;
      from.set([tx * 1.6 + Math.cos(a) * rad, ty + (r() - 0.3) * 16, tz + Math.sin(a) * rad - 6], i * 3);
      const dot = "dot" in c;
      meta.set([dot ? 0.999 : Math.min(0.95, (c.x / 28) * 0.75 + r() * 0.2), dot ? 1 : 2], i * 2);
      i++;
    }
  }
  return {
    count,
    from,
    to,
    meta,
    size: 0.94,
    lift: 2.4,
    swell: 0,
    blink: 0.05,
    solid: 0.94,
    lensLift: 0.22,
    camera: { eye: [0, 3.2, 21], target: [0, 0, -0.5], fov: 30 },
  };
}
