"use client";

import { useEffect, useRef } from "react";

type Palette = { ink: [number, number, number]; violet: [number, number, number]; dark: boolean };

/** Reads --ink and --violet as RGB from the live theme. */
function readPalette(): Palette {
  const probe = document.createElement("span");
  probe.style.display = "none";
  document.body.appendChild(probe);
  const rgb = (v: string): [number, number, number] => {
    probe.style.color = `var(${v})`;
    const m = getComputedStyle(probe).color.match(/[\d.]+/g) ?? ["0", "0", "0"];
    // oklch() or color() strings fall back through the canvas below.
    if (!getComputedStyle(probe).color.startsWith("rgb")) {
      const c = document.createElement("canvas").getContext("2d");
      if (c) {
        c.fillStyle = getComputedStyle(probe).color;
        c.fillRect(0, 0, 1, 1);
        const d = c.getImageData(0, 0, 1, 1).data;
        return [d[0], d[1], d[2]];
      }
    }
    return [Number(m[0]), Number(m[1]), Number(m[2])];
  };
  const ink = rgb("--ink");
  const violet = rgb("--violet");
  probe.remove();
  return { ink, violet, dark: ink[0] > 128 };
}

/** Calls back on theme changes (class or data-theme on <html>). */
function onThemeChange(cb: () => void): () => void {
  const mo = new MutationObserver(cb);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme", "style"] });
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  mq.addEventListener("change", cb);
  return () => {
    mo.disconnect();
    mq.removeEventListener("change", cb);
  };
}

type Frame = (t: number) => void;
type Pointer = { x: number; y: number; on: boolean };

/** Smooth 3D value noise in [0, 1]: slow, soft drift with no visible direction. */
function makeNoise(seed = 7) {
  const perm = new Uint8Array(512);
  let s = seed;
  for (let i = 0; i < 256; i++) perm[i] = i;
  for (let i = 255; i > 0; i--) {
    s = (s * 16807) % 2147483647;
    const j = s % (i + 1);
    [perm[i], perm[j]] = [perm[j], perm[i]];
  }
  for (let i = 0; i < 256; i++) perm[i + 256] = perm[i];
  const h = (x: number, y: number, z: number) => perm[perm[perm[x & 255] + (y & 255)] + (z & 255)] / 255;
  const f = (t: number) => t * t * (3 - 2 * t);
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  return (x: number, y: number, z: number) => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const zi = Math.floor(z);
    const u = f(x - xi);
    const v = f(y - yi);
    const w = f(z - zi);
    const c = (dx: number, dy: number, dz: number) => h(xi + dx, yi + dy, zi + dz);
    return lerp(
      lerp(lerp(c(0, 0, 0), c(1, 0, 0), u), lerp(c(0, 1, 0), c(1, 1, 0), u), v),
      lerp(lerp(c(0, 0, 1), c(1, 0, 1), u), lerp(c(0, 1, 1), c(1, 1, 1), u), v),
      w,
    );
  };
}

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * The mark's pixels as a quiet grid. Soft patches of slightly brighter pixels drift very slowly
 * (noise, no direction), a few single pixels breathe in and out, now and then one pixel glows up
 * with a soft violet halo and fades back, and the pointer is followed by an eased lens that lifts
 * and tints the pixels under it. No lines, no sweeps.
 */
function pixels(ctx: CanvasRenderingContext2D, w: number, h: number, p: Palette, pointer: Pointer): Frame {
  const noise = makeNoise(5);
  const gap = w < 640 ? 22 : 26;
  const cols = Math.ceil(w / gap) + 1;
  const rows = Math.ceil(h / gap) + 1;
  const ox = (w - (cols - 1) * gap) / 2;
  const oy = (h - (rows - 1) * gap) / 2;
  // Per pixel: a phase and a speed for its breathing; only ~1 in 9 breathes at all.
  const n = cols * rows;
  const phase = new Float32Array(n);
  const breathes = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const r = Math.sin(i * 12.9898) * 43758.5453;
    const f = r - Math.floor(r);
    phase[i] = f * Math.PI * 2;
    breathes[i] = f > 0.89 ? 1 : 0;
  }
  const [ir, ig, ib] = p.ink;
  const [vr, vg, vb] = p.violet;
  const base = p.dark ? 0.05 : 0.045;
  // The lens trails the pointer and fades in and out instead of snapping.
  const lens = { x: pointer.x, y: pointer.y, k: 0 };
  // Glows: a pixel lights up (~0.9s), holds, and fades (~2s). At most a handful at once, spread
  // out so two never bloom side by side.
  const glows: { x: number; y: number; born: number; life: number }[] = [];
  const MAX_GLOWS = w < 640 ? 3 : 5;
  let lastT = -1;
  const glowLevel = (u: number) => smoothstep(0, 0.3, u) * (1 - smoothstep(0.45, 1, u));
  return (t) => {
    ctx.clearRect(0, 0, w, h);
    const ts = t / 1000;
    const dt = lastT < 0 ? 0 : Math.min(0.1, ts - lastT);
    lastT = ts;
    for (let g = glows.length - 1; g >= 0; g--) if (ts - glows[g].born > glows[g].life) glows.splice(g, 1);
    // About one new glow every 0.8s while there is room.
    if (glows.length < MAX_GLOWS && Math.random() < dt * 1.25) {
      const gx = ox + Math.floor(Math.random() * cols) * gap;
      const gy = oy + Math.floor(Math.random() * rows) * gap;
      if (glows.every((o) => Math.hypot(o.x - gx, o.y - gy) > gap * 6)) {
        glows.push({ x: gx, y: gy, born: ts, life: 2.6 + Math.random() * 1.6 });
      }
    }
    lens.x += (pointer.x - lens.x) * 0.14;
    lens.y += (pointer.y - lens.y) * 0.14;
    lens.k += ((pointer.on ? 1 : 0) - lens.k) * 0.08;
    const R = 170;
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const i = y * cols + x;
        const px = ox + x * gap;
        const py = oy + y * gap;
        const cloud = smoothstep(0.55, 0.85, noise(px * 0.0032, py * 0.0032, ts * 0.045));
        const breath = breathes[i] ? (0.5 - 0.5 * Math.cos(ts * 0.5 + phase[i])) ** 3 : 0;
        let k = 0;
        if (lens.k > 0.01) {
          const d = Math.hypot(px - lens.x, py - lens.y);
          if (d < R) k = smoothstep(R, 0, d) * lens.k;
        }
        const a = base + cloud * 0.07 + breath * 0.12 + k * 0.4;
        const size = 1.6 + k * 1.6;
        if (k > 0.02) {
          // Ink to violet across the lens.
          const m = Math.min(1, k * 1.3);
          ctx.fillStyle = `rgba(${Math.round(ir + (vr - ir) * m)},${Math.round(ig + (vg - ig) * m)},${Math.round(ib + (vb - ib) * m)},${a.toFixed(3)})`;
        } else {
          ctx.fillStyle = `rgba(${ir},${ig},${ib},${a.toFixed(3)})`;
        }
        ctx.fillRect(px - size / 2, py - size / 2, size, size);
      }
    }
    for (const g of glows) {
      const e = glowLevel((ts - g.born) / g.life);
      if (e < 0.01) continue;
      const halo = 18 + e * 10;
      const grad = ctx.createRadialGradient(g.x, g.y, 0, g.x, g.y, halo);
      grad.addColorStop(0, `rgba(${vr},${vg},${vb},${(e * (p.dark ? 0.32 : 0.42)).toFixed(3)})`);
      grad.addColorStop(1, `rgba(${vr},${vg},${vb},0)`);
      ctx.fillStyle = grad;
      ctx.fillRect(g.x - halo, g.y - halo, halo * 2, halo * 2);
      const size = 1.6 + e * 1.8;
      ctx.fillStyle = `rgba(${vr},${vg},${vb},${Math.min(1, base + e * 0.85).toFixed(3)})`;
      ctx.fillRect(g.x - size / 2, g.y - size / 2, size, size);
    }
  };
}

function PixelCanvas() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const pointer: Pointer = { x: window.innerWidth / 2, y: window.innerHeight / 3, on: false };
    let frame: Frame = () => {};
    let raf = 0;
    let visible = !document.hidden;
    const t0 = performance.now();

    const setup = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = window.innerWidth;
      const h = window.innerHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      frame = pixels(ctx, w, h, readPalette(), pointer);
      frame(reduce ? 20000 : performance.now() - t0);
    };
    // Every frame, so the lens glides; the drift itself is slow enough to cost little.
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      // Hidden tab, or faded out by the host (scrolled past the hero): skip the frame.
      if (!visible || canvas.closest("[data-off='true']")) return;
      frame(now - t0);
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || reduce) return;
      pointer.x = e.clientX;
      pointer.y = e.clientY;
      pointer.on = true;
    };
    const onLeave = () => {
      pointer.on = false;
    };
    const onVis = () => {
      visible = !document.hidden;
    };
    let resizeT = 0;
    const onResize = () => {
      clearTimeout(resizeT);
      resizeT = window.setTimeout(setup, 120);
    };

    setup();
    if (!reduce) raf = requestAnimationFrame(loop);
    window.addEventListener("pointermove", onMove, { passive: true });
    document.documentElement.addEventListener("pointerleave", onLeave);
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("resize", onResize);
    const offTheme = onThemeChange(() => requestAnimationFrame(setup));
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(resizeT);
      window.removeEventListener("pointermove", onMove);
      document.documentElement.removeEventListener("pointerleave", onLeave);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("resize", onResize);
      offTheme();
    };
  }, []);
  return <canvas ref={ref} className="backdrop-canvas" />;
}

/** The hero's background: the pixel field, fixed behind the page, decorative only. */
export function Backdrop() {
  return (
    <div className="backdrop" aria-hidden="true">
      <PixelCanvas />
    </div>
  );
}
