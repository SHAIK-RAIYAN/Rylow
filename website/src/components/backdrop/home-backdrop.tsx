"use client";

import { useEffect, useRef, useState } from "react";
import { Backdrop, onThemeChange, readPalette } from "./backdrop";
import type { HeroPainterId, HeroPointer } from "./hero-painters";

const HEROES = [
  { id: "world", name: "World" },
  { id: "landscape", name: "Night valley" },
  { id: "agents", name: "Agent grid" },
  { id: "prompts", name: "Prompt matrix" },
  { id: "repo", name: "Repo map" },
  { id: "blockwork", name: "Blockwork (backup)" },
] as const;
type HeroId = (typeof HEROES)[number]["id"];
const KEY = "rylow:hero";
/** Until the owner picks one. */
const DEFAULT: HeroId = "world";

/**
 * The hero's ground. Picks a variant from ?hero=, then this browser's last choice, then the
 * default; in development a switcher sits bottom-left to compare them.
 */
export function HomeBackdrop() {
  const [hero, setHero] = useState<HeroId | null>(null);
  useEffect(() => {
    const ids = HEROES.map((h) => h.id) as string[];
    // Variants are for comparing in development; production always shows the default (a choice
    // saved from the dev switcher must never replace it there).
    if (process.env.NODE_ENV !== "development") {
      setHero(DEFAULT);
      return;
    }
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(KEY);
    } catch {}
    const q = new URLSearchParams(window.location.search).get("hero");
    setHero(([q, saved].find((v) => v && ids.includes(v)) as HeroId | undefined) ?? DEFAULT);
  }, []);
  const choose = (id: HeroId) => {
    setHero(id);
    try {
      localStorage.setItem(KEY, id);
    } catch {}
  };
  if (!hero) return null;
  return (
    <>
      {hero === "world" ? (
        <WorldBackdrop />
      ) : hero === "blockwork" ? (
        <BlockworkBackdrop />
      ) : hero === "landscape" ? (
        <LandscapeBackdrop />
      ) : (
        <PainterBackdrop key={hero} painter={hero} />
      )}
      {process.env.NODE_ENV === "development" && (
        <div className="backdrop-switch" role="group" aria-label="Hero background">
          {HEROES.map((h, i) => (
            <button key={h.id} type="button" aria-pressed={h.id === hero} onClick={() => choose(h.id)}>
              {i + 1} · {h.name}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

// What each chapter of the page asks of the world, and how much of a veil the copy needs.
const CHAPTERS: Record<string, { aurora: number; flies: number; dawn: number; veil: number }> = {
  dusk: { aurora: 0, flies: 0, dawn: 0, veil: 0.18 },
  night: { aurora: 0, flies: 0, dawn: 0, veil: 0.5 },
  stage: { aurora: 0, flies: 0, dawn: 0, veil: 0 },
  aurora: { aurora: 1, flies: 0, dawn: 0, veil: 0.35 },
  flies: { aurora: 0.25, flies: 1, dawn: 0, veil: 0.4 },
  dawn: { aurora: 0, flies: 0, dawn: 1, veil: 0.12 },
};

/**
 * The world (see world/world-shader.ts): the whole home page is one journey down a valley over
 * one night's work. The scroll moves the camera; the chapter in view sets the sky (aurora for
 * voice, fireflies for sub-agents, sunrise at the close) and a soft veil under reading-heavy
 * sections. The session stage and the footer show this world instead of their own landscapes.
 * Loaded at idle; without WebGL2 the page keeps its own landscapes; reduced motion draws still
 * frames as you scroll.
 */
function WorldBackdrop() {
  const host = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const veilRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = host.current;
    const canvas = canvasRef.current;
    const veil = veilRef.current;
    if (!el || !canvas || !veil) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let disposed = false;
    let cleanup = () => {};
    const start = async () => {
      const { createWorld } = await import("@/components/world/world-shader");
      if (disposed) return;
      let px = 4;
      const world = await createWorld(canvas, px);
      if (!world) return;
      // Torn down while the shader compiled (remount, hot reload): never leave an orphan
      // drawing into the same canvas as the live world.
      if (disposed) {
        world.dispose();
        return;
      }
      // Stills only (one frame per scroll stop) for reduced motion and software-emulated GPUs.
      const stills = reduce || world.software;
      const pal = readPalette();
      world.setDay(!pal.dark, true);
      world.setViolet(pal.violet);
      let isDay = !pal.dark;
      document.documentElement.dataset.world = "on";
      let raf = 0;
      let dirty = true;
      let stillTimer = 0;
      const t0 = performance.now();
      const chapter = () => {
        const mid = window.innerHeight * 0.5;
        let name = "dusk";
        for (const s of document.querySelectorAll<HTMLElement>("[data-world]")) {
          if (s.offsetHeight === 0) continue;
          const r = s.getBoundingClientRect();
          if (r.top <= mid && r.bottom >= mid) name = s.classList.contains("session-wrap") ? "stage" : (s.dataset.world ?? name);
        }
        return CHAPTERS[name] ?? CHAPTERS.dusk;
      };
      const onScroll = () => {
        const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
        const c = chapter();
        world.set({ progress: Math.min(1, window.scrollY / max), aurora: c.aurora, flies: c.flies, dawn: c.dawn });
        // Daylight is brighter behind the copy: a little more veil (never over the stage).
        // Phones put copy across the whole width: a little more veil there too.
        const boost = (isDay ? 0.2 : 0) + (window.innerWidth < 640 ? 0.15 : 0);
        veil.style.opacity = String(c.veil > 0 ? Math.min(0.85, c.veil + boost) : 0);
        // Stills redraw once the scroll settles, not on every scroll frame.
        clearTimeout(stillTimer);
        stillTimer = window.setTimeout(() => {
          dirty = true;
        }, 120);
      };
      // 30 fps: the world moves slowly. If frames still come late on this device, the world
      // steps to chunkier pixels (cheaper), and finally to stills.
      let last = 0;
      const slow: number[] = [];
      let stillsNow = stills;
      const loop = (now: number) => {
        raf = requestAnimationFrame(loop);
        if (document.hidden) return;
        if (stillsNow) {
          if (!dirty) return;
          dirty = false;
          world.frame(30000);
          return;
        }
        if (now - last < 32) return;
        if (last) slow.push(now - last);
        last = now;
        world.frame(now - t0);
        // Only a sustained slowdown (3 s of frames, median under ~16 fps) coarsens the pixels;
        // a burst of fast scrolling does not. Resizing clears the canvas, so draw again at once.
        if (slow.length >= 90) {
          const p50 = slow.sort((a, b) => a - b)[45];
          slow.length = 0;
          if (p50 > 60 && px < 7) {
            px += 1.5;
            world.setPixel(px);
            world.frame(now - t0);
          }
        }
      };
      const onMove = (e: PointerEvent) => {
        if (e.pointerType !== "mouse" || reduce) return;
        world.setPointer(e.clientX / window.innerWidth - 0.5, 0.5 - e.clientY / window.innerHeight);
      };
      const onResize = () => {
        world.resize();
        onScroll();
        // Resizing clears the canvas: redraw now (stills would otherwise stay blank).
        world.frame(stillsNow ? 30000 : performance.now() - t0);
      };
      const offTheme = onThemeChange(() =>
        requestAnimationFrame(() => {
          const pl = readPalette();
          world.setDay(!pl.dark, reduce);
          world.setViolet(pl.violet);
          isDay = !pl.dark;
          onScroll();
          dirty = true;
        }),
      );
      onScroll();
      el.dataset.ready = "true";
      // The first frame now; the animation once the page has finished loading and settled.
      world.frame(30000);
      dirty = false;
      const go = () => {
        if (!disposed) raf = requestAnimationFrame(loop);
      };
      if (document.readyState === "complete") setTimeout(go, 1200);
      else window.addEventListener("load", () => setTimeout(go, 1200), { once: true });
      window.addEventListener("scroll", onScroll, { passive: true });
      window.addEventListener("pointermove", onMove, { passive: true });
      window.addEventListener("resize", onResize);
      // The canvas's own box changing (layout settling after a refresh) resizes and redraws.
      const ro = new ResizeObserver(() => onResize());
      ro.observe(canvas);
      cleanup = () => {
        cancelAnimationFrame(raf);
        ro.disconnect();
        window.removeEventListener("scroll", onScroll);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("resize", onResize);
        offTheme();
        world.dispose();
        delete document.documentElement.dataset.world;
      };
    };
    const idle = (cb: () => void) =>
      typeof window.requestIdleCallback === "function" ? window.requestIdleCallback(cb, { timeout: 1000 }) : setTimeout(cb, 250);
    const run = () => {
      start().catch((err) => console.warn("world: failed to start, keeping the page's own landscapes", err));
    };
    idle(run);
    // If the GPU drops the context (it can on a refresh under GPU pressure), start again once
    // the browser gives it back.
    const onLost = (e: Event) => {
      e.preventDefault();
      cleanup();
      cleanup = () => {};
    };
    const onRestored = () => {
      if (!disposed) run();
    };
    canvas.addEventListener("webglcontextlost", onLost);
    canvas.addEventListener("webglcontextrestored", onRestored);
    return () => {
      disposed = true;
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
      cleanup();
    };
  }, []);
  return (
    <div ref={host} className="hero-backdrop world-host" aria-hidden="true">
      <canvas ref={canvasRef} className="blocks-canvas world-canvas" />
      <div ref={veilRef} className="world-veil" />
    </div>
  );
}

/**
 * The night valley (see landscape-shader.ts): a pixel-art landscape in one shader. Night in the dark
 * theme, morning in the light one, with a sunrise between them; the light leans toward the pointer.
 * Loaded at idle; without WebGL2 the 2D pixel field stands in; reduced motion holds one frame.
 */
function LandscapeBackdrop() {
  const host = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [fallback, setFallback] = useState(false);
  useEffect(() => {
    const el = host.current;
    const canvas = canvasRef.current;
    if (!el || !canvas) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let disposed = false;
    let cleanup = () => {};
    const start = async () => {
      const { createLandscape } = await import("./landscape-shader");
      if (disposed) return;
      const pixel = window.innerWidth < 640 ? 3 : 4;
      const ls = createLandscape(canvas, pixel);
      if (!ls) {
        setFallback(true);
        return;
      }
      const pal = readPalette();
      ls.setDark(pal.dark, true);
      ls.setViolet(pal.violet);
      let raf = 0;
      let left = heroLeft();
      const t0 = performance.now();
      const draw = (now: number) => ls.frame(reduce ? 9000 : now - t0);
      const loop = (now: number) => {
        raf = requestAnimationFrame(loop);
        if (document.hidden || left <= 0.001) return;
        draw(now);
      };
      const onScroll = () => {
        left = heroLeft();
        el.style.opacity = String(Math.min(1, left * 3));
        if (reduce) draw(performance.now());
      };
      const onMove = (e: PointerEvent) => {
        if (e.pointerType !== "mouse" || reduce) return;
        ls.setPointer(e.clientX / window.innerWidth, 1 - e.clientY / window.innerHeight);
      };
      const onLeave = () => ls.setPointer(null);
      const onResize = () => {
        ls.resize();
        if (reduce) draw(performance.now());
      };
      const offTheme = onThemeChange(() =>
        requestAnimationFrame(() => {
          const pl = readPalette();
          ls.setDark(pl.dark, reduce);
          ls.setViolet(pl.violet);
          if (reduce) draw(performance.now());
        }),
      );
      onScroll();
      draw(performance.now());
      el.dataset.ready = "true";
      if (!reduce) raf = requestAnimationFrame(loop);
      window.addEventListener("scroll", onScroll, { passive: true });
      window.addEventListener("pointermove", onMove, { passive: true });
      document.documentElement.addEventListener("pointerleave", onLeave);
      window.addEventListener("resize", onResize);
      cleanup = () => {
        cancelAnimationFrame(raf);
        window.removeEventListener("scroll", onScroll);
        window.removeEventListener("pointermove", onMove);
        document.documentElement.removeEventListener("pointerleave", onLeave);
        window.removeEventListener("resize", onResize);
        offTheme();
        ls.dispose();
      };
    };
    const idle = (cb: () => void) =>
      typeof window.requestIdleCallback === "function" ? window.requestIdleCallback(cb, { timeout: 1200 }) : setTimeout(cb, 300);
    idle(() => {
      start().catch((err) => {
        console.warn("landscape: failed to start, using the fallback", err);
        if (!disposed) setFallback(true);
      });
    });
    return () => {
      disposed = true;
      cleanup();
    };
  }, []);
  return (
    <div ref={host} className="hero-backdrop" aria-hidden="true">
      {fallback ? <Backdrop /> : <canvas ref={canvasRef} className="blocks-canvas landscape-canvas" />}
    </div>
  );
}

/** A 2D hero (agents, prompts, repo): one canvas, 60 fps while visible, a still frame under reduced motion. */
function PainterBackdrop({ painter }: { painter: HeroPainterId }) {
  const host = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = host.current;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!el || !canvas || !ctx) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const ptr: HeroPointer = { x: -999, y: -999, on: false, clicks: [] };
    let frame = (_t: number) => {};
    let raf = 0;
    let disposed = false;
    let left = heroLeft();
    const t0 = performance.now();
    const setup = async () => {
      const { HERO_PAINTERS } = await import("./hero-painters");
      if (disposed) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = window.innerWidth;
      const h = window.innerHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      frame = HERO_PAINTERS[painter](ctx, w, h, readPalette(), ptr);
      frame(reduce ? 6000 : performance.now() - t0);
      el.dataset.ready = "true";
    };
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (document.hidden || left <= 0.001) return;
      frame(now - t0);
    };
    const onScroll = () => {
      left = heroLeft();
      el.style.opacity = String(Math.min(1, left * 3));
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      ptr.x = e.clientX;
      ptr.y = e.clientY;
      ptr.on = true;
    };
    const onLeave = () => {
      ptr.on = false;
    };
    // Clicks on empty hero space (not on links, buttons or text) reach the painter.
    const onClick = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (left < 0.5 || t.closest("a,button,input,textarea,pre,code,[role=button],h1,p,nav")) return;
      ptr.clicks.push({ x: e.clientX, y: e.clientY });
    };
    let resizeT = 0;
    const onResize = () => {
      clearTimeout(resizeT);
      resizeT = window.setTimeout(setup, 150);
    };
    onScroll();
    setup().then(() => {
      if (!reduce && !disposed) raf = requestAnimationFrame(loop);
    });
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("click", onClick);
    document.documentElement.addEventListener("pointerleave", onLeave);
    window.addEventListener("resize", onResize);
    const offTheme = onThemeChange(() => requestAnimationFrame(() => void setup()));
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      clearTimeout(resizeT);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("click", onClick);
      document.documentElement.removeEventListener("pointerleave", onLeave);
      window.removeEventListener("resize", onResize);
      offTheme();
    };
  }, [painter]);
  return (
    <div ref={host} className="hero-backdrop" aria-hidden="true">
      <canvas ref={canvasRef} className="blocks-canvas" />
    </div>
  );
}

const clamp = (v: number) => Math.min(1, Math.max(0, v));
const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/**
 * How much of the hero is left: 1 at the top, 0 once the session stage fills the screen width
 * (the stage's own expansion curve, smooth(0, 0.07, p)); on phones, as the session list nears the top.
 */
function heroLeft(): number {
  const vh = window.innerHeight;
  const stage = document.querySelector<HTMLElement>(".session-wrap");
  const list = document.querySelector<HTMLElement>(".session-list-only");
  if (stage && stage.offsetHeight > 0) {
    const top = stage.getBoundingClientRect().top;
    const p = clamp(-top / Math.max(1, stage.offsetHeight - vh));
    // Undoing starts while the stage is still rising (1 -> 0.35), and ends as it reaches full
    // width (0.35 -> 0): one continuous curve.
    if (top > 0) return 0.35 + 0.65 * smooth(0, 0.6, top / vh);
    return 0.35 * (1 - smooth(0, 0.07, p));
  }
  if (list && list.offsetHeight > 0) return clamp(list.getBoundingClientRect().top / (vh * 0.6));
  return 1;
}

/**
 * The hero's ground: Blockwork. A sea of blocks is built in front of you on load (they fall in
 * from the sky, nearest first), swells slowly, rises and turns violet under the pointer, and a
 * few blocks light up and fade on their own. Scrolling into the session undoes it: the blocks lift
 * back into the sky; scrolling back builds it again. WebGL2 is loaded at idle after first paint;
 * without it (or if it fails) the 2D pixel field stands in. Reduced motion: one still frame.
 */
function BlockworkBackdrop() {
  const host = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [fallback, setFallback] = useState(false);

  useEffect(() => {
    const el = host.current;
    const canvas = canvasRef.current;
    if (!el || !canvas) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let disposed = false;
    let cleanup = () => {};

    const start = async () => {
      const [{ createBlocks }, { seaScene }] = await Promise.all([import("@/components/blocks/engine"), import("@/components/blocks/scenes")]);
      if (disposed) return;
      const small = window.innerWidth < 640;
      const blocks = createBlocks(canvas, seaScene(small), readPalette(), small ? 1.25 : 1.5);
      if (!blocks) {
        setFallback(true);
        return;
      }
      let raf = 0;
      let visible = !document.hidden;
      const t0 = performance.now();
      const INTRO_MS = 2600;
      let left = heroLeft();

      const draw = (now: number) => {
        const intro = reduce ? 1 : Math.min(1, (now - t0) / INTRO_MS);
        blocks.setMorph(intro * left);
        blocks.frame(reduce ? 0 : now - t0);
      };
      const loop = (now: number) => {
        raf = requestAnimationFrame(loop);
        if (!visible || left <= 0.001) return;
        draw(now);
      };
      const onScroll = () => {
        left = heroLeft();
        el.style.opacity = String(Math.min(1, left * 4));
        el.dataset.off = left <= 0.001 ? "true" : "false";
        if (reduce) draw(performance.now());
      };
      const onMove = (e: PointerEvent) => {
        if (e.pointerType !== "mouse" || reduce) return;
        const x = (e.clientX / window.innerWidth) * 2 - 1;
        const y = 1 - (e.clientY / window.innerHeight) * 2;
        blocks.setPointer(x, y, true);
        // A little parallax: the camera leans toward the pointer.
        blocks.setOrbit(x * 0.045, -y * 0.018);
      };
      const onLeave = () => {
        blocks.setPointer(0, 0, false);
        blocks.setOrbit(0, 0);
      };
      const onVis = () => {
        visible = !document.hidden;
      };
      const onResize = () => {
        blocks.resize();
        onScroll();
        if (reduce) draw(performance.now());
      };
      const offTheme = onThemeChange(() =>
        requestAnimationFrame(() => {
          blocks.setPalette(readPalette());
          if (reduce) draw(performance.now());
        }),
      );

      onScroll();
      el.dataset.ready = "true";
      if (reduce) draw(performance.now());
      else raf = requestAnimationFrame(loop);
      window.addEventListener("scroll", onScroll, { passive: true });
      window.addEventListener("resize", onResize);
      window.addEventListener("pointermove", onMove, { passive: true });
      document.documentElement.addEventListener("pointerleave", onLeave);
      document.addEventListener("visibilitychange", onVis);
      cleanup = () => {
        cancelAnimationFrame(raf);
        window.removeEventListener("scroll", onScroll);
        window.removeEventListener("resize", onResize);
        window.removeEventListener("pointermove", onMove);
        document.documentElement.removeEventListener("pointerleave", onLeave);
        document.removeEventListener("visibilitychange", onVis);
        offTheme();
        blocks.dispose();
      };
    };

    // After first paint and the browser's own work: the hero text never waits for the blocks.
    const idle = (cb: () => void) =>
      typeof window.requestIdleCallback === "function" ? window.requestIdleCallback(cb, { timeout: 1200 }) : setTimeout(cb, 300);
    idle(() => {
      start().catch((err) => {
        console.warn("blocks: failed to start, using the fallback", err);
        if (!disposed) setFallback(true);
      });
    });
    return () => {
      disposed = true;
      cleanup();
    };
  }, []);

  return (
    <div ref={host} className="hero-backdrop" aria-hidden="true">
      {fallback ? <Backdrop /> : <canvas ref={canvasRef} className="blocks-canvas" />}
    </div>
  );
}
