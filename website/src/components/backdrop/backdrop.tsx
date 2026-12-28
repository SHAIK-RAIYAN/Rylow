"use client";

import { useEffect, useRef, useState } from "react";

export type BackdropVariant = "pixels" | "floor" | "contours";
export const BACKDROPS: { id: BackdropVariant; name: string }[] = [
  { id: "pixels", name: "Pixel field" },
  { id: "floor", name: "Work floor" },
  { id: "contours", name: "Night contours" },
];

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

/** Smooth 3D value noise in [0, 1]. */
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

type Frame = (t: number) => void;
type Painter = (ctx: CanvasRenderingContext2D, w: number, h: number, p: Palette, pointer: { x: number; y: number; on: boolean }) => Frame;

/** 1. The mark's pixel grid: a slow diagonal wave runs through it, the pointer lifts a lens. */
const pixels: Painter = (ctx, w, h, p, pointer) => {
  const gap = w < 640 ? 20 : 24;
  const cols = Math.ceil(w / gap) + 1;
  const rows = Math.ceil(h / gap) + 1;
  const phase = new Float32Array(cols * rows).map((_, i) => ((i * 2654435761) % 1000) / 1000);
  const [ir, ig, ib] = p.ink;
  const [vr, vg, vb] = p.violet;
  const base = p.dark ? 0.07 : 0.06;
  return (t) => {
    ctx.clearRect(0, 0, w, h);
    const ts = t / 1000;
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const px = x * gap + gap / 2;
        const py = y * gap + gap / 2;
        // A thin diagonal band sweeping down and right, like a ripple through the logo pixels.
        const band = Math.max(0, Math.sin((px + py) * 0.006 - ts * 0.55)) ** 14;
        const blink = Math.max(0, Math.sin(ts * 0.9 + phase[y * cols + x] * 40)) ** 40;
        let lens = 0;
        if (pointer.on) {
          const d = Math.hypot(px - pointer.x, py - pointer.y);
          lens = Math.max(0, 1 - d / 180) ** 2;
        }
        const a = base + band * 0.22 + blink * 0.18 + lens * 0.5;
        const size = 2 + lens * 3 + band * 1;
        const violet = lens > 0.25 || (band > 0.6 && phase[y * cols + x] > 0.7);
        ctx.fillStyle = violet ? `rgba(${vr},${vg},${vb},${Math.min(1, a * 1.4)})` : `rgba(${ir},${ig},${ib},${a})`;
        ctx.fillRect(px - size / 2, py - size / 2, size, size);
      }
    }
  };
};

/** 3. Topographic contours over slow noise: the ground the footer's night landscape stands on. */
const contours: Painter = (ctx, w, h, p, pointer) => {
  const noise = makeNoise(11);
  const cell = w < 640 ? 18 : 14;
  const cols = Math.ceil(w / cell) + 1;
  const rows = Math.ceil(h / cell) + 1;
  const field = new Float32Array(cols * rows);
  const levels = 9;
  const [ir, ig, ib] = p.ink;
  const [vr, vg, vb] = p.violet;
  return (t) => {
    const z = t / 9000;
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const nx = x * cell * 0.0022;
        const ny = y * cell * 0.0022;
        field[y * cols + x] = noise(nx, ny, z) * 0.7 + noise(nx * 2.1, ny * 2.1, z * 1.6) * 0.3;
      }
    }
    ctx.clearRect(0, 0, w, h);
    ctx.lineWidth = 1;
    for (let l = 1; l < levels; l++) {
      const iso = l / levels;
      const major = l % 3 === 0;
      ctx.beginPath();
      for (let y = 0; y < rows - 1; y++) {
        for (let x = 0; x < cols - 1; x++) {
          const a = field[y * cols + x];
          const b = field[y * cols + x + 1];
          const c = field[(y + 1) * cols + x + 1];
          const d = field[(y + 1) * cols + x];
          const k = (a > iso ? 8 : 0) | (b > iso ? 4 : 0) | (c > iso ? 2 : 0) | (d > iso ? 1 : 0);
          if (k === 0 || k === 15) continue;
          const x0 = x * cell;
          const y0 = y * cell;
          const top = [x0 + ((iso - a) / (b - a)) * cell, y0];
          const right = [x0 + cell, y0 + ((iso - b) / (c - b)) * cell];
          const bottom = [x0 + ((iso - d) / (c - d)) * cell, y0 + cell];
          const left = [x0, y0 + ((iso - a) / (d - a)) * cell];
          const seg = (p1: number[], p2: number[]) => {
            ctx.moveTo(p1[0], p1[1]);
            ctx.lineTo(p2[0], p2[1]);
          };
          switch (k) {
            case 1: case 14: seg(left, bottom); break;
            case 2: case 13: seg(bottom, right); break;
            case 3: case 12: seg(left, right); break;
            case 4: case 11: seg(top, right); break;
            case 6: case 9: seg(top, bottom); break;
            case 7: case 8: seg(left, top); break;
            case 5: seg(left, top); seg(bottom, right); break;
            case 10: seg(top, right); seg(left, bottom); break;
          }
        }
      }
      ctx.strokeStyle = `rgba(${ir},${ig},${ib},${major ? (p.dark ? 0.13 : 0.12) : p.dark ? 0.06 : 0.055})`;
      ctx.stroke();
    }
    // The pointer warms the lines under it violet.
    if (pointer.on) {
      ctx.save();
      ctx.globalCompositeOperation = "source-atop";
      const g = ctx.createRadialGradient(pointer.x, pointer.y, 0, pointer.x, pointer.y, 220);
      g.addColorStop(0, `rgba(${vr},${vg},${vb},0.9)`);
      g.addColorStop(1, `rgba(${vr},${vg},${vb},0)`);
      ctx.fillStyle = g;
      ctx.fillRect(pointer.x - 220, pointer.y - 220, 440, 440);
      ctx.restore();
    }
  };
};

const PAINTERS: Partial<Record<BackdropVariant, Painter>> = { pixels, contours };

function CanvasBackdrop({ variant }: { variant: "pixels" | "contours" }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const pointer = { x: 0, y: 0, on: false };
    let frame: Frame = () => {};
    let raf = 0;
    let last = 0;
    let visible = !document.hidden;
    const t0 = performance.now();

    const setup = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = window.innerWidth;
      const h = window.innerHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      frame = (PAINTERS[variant] as Painter)(ctx, w, h, readPalette(), pointer);
      frame(reduce ? 4000 : performance.now() - t0);
    };
    // 30 fps is plenty for a background, and halves the work.
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (!visible || now - last < 33) return;
      last = now;
      frame(now - t0);
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      pointer.x = e.clientX;
      pointer.y = e.clientY;
      pointer.on = true;
      if (reduce) frame(4000);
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
  }, [variant]);
  return <canvas ref={ref} className="backdrop-canvas" />;
}

// Real lines from Rylow sessions: what the agent's work looks like, laid out as a floor.
const FLOOR_LINES = [
  "> fix the failing test in src/auth.ts",
  "● Read src/auth.ts · 84 lines",
  "● Grep \"refreshToken\" · 6 matches",
  "● Edit src/auth.ts",
  "-   if (token.exp < now) return null;",
  "+   if (token.exp <= now) return refresh(token);",
  "● Bash npm test",
  "  ✓ 48 passed · 0 failed",
  "/undo  restores 1 file",
  "> add tests for src/utils.ts",
  "● Write test/utils.test.ts",
  "+ describe(\"slugify\", () => {",
  "● Bash npx vitest run utils",
  "  ✓ 12 passed",
  "/model  qwen3-coder · free",
  "/mode   ask · auto-edit · auto",
  "● Read package.json",
  "> why is the build slow?",
  "● Bash npm run build -- --profile",
  "  ✓ built in 1.9s",
  "/compact  keep the API decisions",
  "● Edit README.md",
  "+ ## Install",
  "/voice  hold Space to talk",
];

/** 2. The agent's work as a floor: lines of real sessions on a plane that recedes into the dark. */
function FloorBackdrop() {
  const ref = useRef<HTMLDivElement>(null);
  const [lines] = useState(() => {
    const out: string[] = [];
    for (let i = 0; i < 6; i++) out.push(...FLOOR_LINES);
    return out;
  });
  useEffect(() => {
    const el = ref.current;
    if (!el || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let raf = 0;
    const tx = { x: 0, y: 0, cx: 0, cy: 0 };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      tx.x = e.clientX / window.innerWidth - 0.5;
      tx.y = e.clientY / window.innerHeight - 0.5;
      if (!raf) raf = requestAnimationFrame(tick);
    };
    const tick = () => {
      tx.cx += (tx.x - tx.cx) * 0.08;
      tx.cy += (tx.y - tx.cy) * 0.08;
      el.style.setProperty("--fx", tx.cx.toFixed(4));
      el.style.setProperty("--fy", tx.cy.toFixed(4));
      raf = Math.abs(tx.x - tx.cx) + Math.abs(tx.y - tx.cy) > 0.001 ? requestAnimationFrame(tick) : 0;
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", onMove);
    };
  }, []);
  return (
    <div ref={ref} className="floor">
      <div className="floor-plane">
        <div className="floor-scroll">
          {[0, 1].map((copy) => (
            <div key={copy} className="floor-cols" aria-hidden="true">
              {[0, 1, 2].map((col) => (
                <div key={col} className="floor-col">
                  {lines.slice(col * 7, col * 7 + 60).map((l, i) => (
                    <div
                      // biome-ignore lint/suspicious/noArrayIndexKey: static decorative list
                      key={i}
                      className={
                        l.startsWith("+")
                          ? "floor-add"
                          : l.startsWith("-")
                            ? "floor-del"
                            : l.startsWith(">") || l.startsWith("/")
                              ? "floor-ask"
                              : l.includes("✓")
                                ? "floor-ok"
                                : undefined
                      }
                    >
                      {l}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
      <div className="floor-horizon" />
    </div>
  );
}

/** The home page's background: fixed behind everything, decorative only. */
export function Backdrop({ variant }: { variant: BackdropVariant }) {
  return (
    <div className="backdrop" data-variant={variant} aria-hidden="true">
      {variant === "floor" ? <FloorBackdrop /> : <CanvasBackdrop key={variant} variant={variant} />}
    </div>
  );
}
