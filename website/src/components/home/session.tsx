"use client";

import { type CSSProperties, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Landscape } from "@/components/landscape/landscape";
import { type Frame, Screen, TERMINAL_THEME } from "@/components/terminal/screen";
import first from "@/data/frames/session-first.json";
import { SHOWN_THEMES } from "@/data/themes";
import type { Note, Shot, Step } from "./session-steps";
import { STEP_ORDER, STEP_TEXT } from "./session-text";
import "./session.css";

const COLS = 92;
const ROWS = 30;
const PROMPT = "fix the failing test in src/auth.ts";
const PROMPT_COL = 4; // "│ > " comes first on the prompt row
const PROMPT_ROW = 27;

type Steps = typeof import("./session-steps");
// Short names for the step list beside the big line.
const LABELS: Record<string, string> = {
  ask: "Ask",
  reads: "It reads",
  edit: "The edit",
  command: "The command",
  checks: "The check",
  undo: "/undo",
  themes: "Themes",
  models: "Models",
};
// Until the steps load, the stage can show its first screen: the typed prompt.
const FIRST: Step = {
  id: "ask",
  ...STEP_TEXT.ask,
  shots: [{ dark: first.dark as unknown as Frame, light: first.light as unknown as Frame }],
  cam: { s: 1, col: 46, row: 15 },
  weight: 1,
  compact: [],
};

function anchor(frame: Frame, find: string) {
  for (let y = 0; y < frame.lines.length; y++) {
    const at = frame.lines[y].map((r) => r.t).join("").indexOf(find);
    if (at >= 0) return { row: y, col: at, end: at + find.length };
  }
  return null;
}

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));

/**
 * A step's caption: words blur in one after another (the muted half follows the ink half); on the
 * next step the whole line lifts and blurs out while the new one arrives in its place.
 */
function CaptionLine({ title, muted }: { title: string; muted: string }) {
  const words = [...title.split(" ").map((w) => ({ w, m: false })), ...muted.split(" ").map((w) => ({ w, m: true }))];
  return (
    <motion.span
      className="session-title-line"
      initial="hidden"
      animate="shown"
      exit={{ opacity: 0, y: -10, filter: "blur(6px)", transition: { duration: 0.22, ease: [0.4, 0, 1, 1] } }}
      variants={{ shown: { transition: { staggerChildren: 0.035 } } }}
    >
      {words.map(({ w, m }, i) => (
        <motion.span
          // biome-ignore lint/suspicious/noArrayIndexKey: words of one fixed line
          key={i}
          className={m ? "text-ink-3" : undefined}
          style={{ display: "inline-block", marginRight: "0.25em" }}
          variants={{
            hidden: { opacity: 0, y: 8, filter: "blur(6px)" },
            shown: { opacity: 1, y: 0, filter: "blur(0px)", transition: { duration: 0.45, ease: [0.22, 1, 0.36, 1] } },
          }}
        >
          {w}
        </motion.span>
      ))}
    </motion.span>
  );
}

/** The window: macOS chrome, a real screen at 92 × 30 cells, a camera that frames the step. */
function Window({ shot, cam, note, typed }: { shot: Shot; cam: Step["cam"]; note?: Note; typed: number | null }) {
  const camEl = useRef<HTMLDivElement>(null);
  const [t, setT] = useState({ x: 0, y: 0 });

  // Centre the camera's cell in the screen, never showing past the screen's edges. Measured on
  // the camera layer itself (offset sizes ignore its transform).
  const frameCam = useCallback(() => {
    const el = camEl.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const cw = w / COLS;
    const lh = h / ROWS;
    const x = clamp(w / 2 - cam.s * (cam.col + 0.5) * cw, w - cam.s * w, 0);
    // Snap to whole rows, so the top edge never slices a line of text in half.
    const step = cam.s * lh;
    const y = Math.round(clamp(h / 2 - cam.s * (cam.row + 0.5) * lh, h - cam.s * h, 0) / step) * step;
    setT({ x, y });
  }, [cam]);

  useLayoutEffect(() => {
    frameCam();
    const ro = new ResizeObserver(frameCam);
    if (camEl.current) ro.observe(camEl.current);
    return () => ro.disconnect();
  }, [frameCam]);

  // Frames cross-fade: the new one fades in over the last (380 ms), then the last is dropped.
  const [layers, setLayers] = useState<{ id: number; shot: Shot }[]>([{ id: 0, shot }]);
  useEffect(() => {
    setLayers((l) => (l[l.length - 1].shot === shot ? l : [...l.slice(-1), { id: l[l.length - 1].id + 1, shot }]));
    const t = window.setTimeout(() => setLayers((l) => (l.length > 1 ? l.slice(-1) : l)), 420);
    return () => clearTimeout(t);
  }, [shot]);

  const dark = shot.forceDark;
  const a = note ? anchor(shot.dark, note.find) : null;
  const cell = (c: number) => `calc(var(--term-cell) * ${c})`;
  const line = (r: number) => `calc(var(--term-line) * ${r})`;
  const screen = (frame: Frame, theme: "dark" | "light", shot: Shot, live: boolean) => {
    const ground = shot.ground ?? TERMINAL_THEME[theme];
    return (
      <div className="session-screen" style={{ background: ground.bg }}>
        <Screen frame={frame} theme={theme} ground={shot.ground} />
        {/* Typing intro: the prompt row is uncovered one character at a time, cursor after it. */}
        {live && typed !== null && typed < PROMPT.length && (
          <span
            className="session-typing"
            style={{ left: cell(PROMPT_COL + typed), top: line(PROMPT_ROW), width: cell(PROMPT.length - typed), background: ground.bg }}
          >
            <span className="session-cursor" />
          </span>
        )}
      </div>
    );
  };

  return (
    <div className={`session-window mac-window ${dark ? "mac-window-dark" : ""}`} style={dark && shot.ground ? ({ "--mw-ground": shot.ground.bg } as CSSProperties) : undefined}>
      <div className="mac-titlebar">
        <span className="flex gap-2" aria-hidden="true">
          <span className="mac-light bg-[#ff5f57]" />
          <span className="mac-light bg-[#febc2e]" />
          <span className="mac-light bg-[#28c840]" />
        </span>
        <span className="mac-title">api — rylow — 92×30</span>
      </div>
      <div className="term-fit session-body">
        {/* The clip sits inside the body's padding, so a zoomed screen never shows in that band. */}
        <div className="session-clip">
        <div ref={camEl} className="session-cam" style={{ transform: `translate3d(${t.x}px, ${t.y}px, 0) scale(${cam.s})` }}>
          {layers.map((l, i) => {
            const live = i === layers.length - 1;
            const both = l.shot.light && !l.shot.forceDark;
            return (
              <div key={l.id} className={i === 0 ? "relative" : "session-frame session-frame-in"}>
                {both && l.shot.light ? (
                  <>
                    <div className="only-dark">{screen(l.shot.dark, "dark", l.shot, live)}</div>
                    <div className="only-light">{screen(l.shot.light, "light", l.shot, live)}</div>
                  </>
                ) : (
                  screen(l.shot.dark, "dark", l.shot, live)
                )}
              </div>
            );
          })}
          {a && note && (
            <span
              className={`session-note ${note.side === "left" ? "session-note-left" : ""}`}
              style={{ left: note.side === "left" ? cell(a.col - 2) : cell(a.end + 3), top: line(a.row) }}
              key={note.text}
            >
              <span className="session-note-line" />
              {note.text}
            </span>
          )}
        </div>
        </div>
      </div>
    </div>
  );
}

/**
 * The page's one subject: a real Rylow session carried down the page. It starts
 * small under the hero and types its prompt; scrolling pushes it in to full size, it sticks
 * (CSS sticky, native scroll, nothing hijacked) and each step of the scroll advances the session,
 * the camera easing to the part the step is about. Phones and reduced motion get the same steps
 * as a list of real frames cropped to 46 columns.
 */
export function Session() {
  const wrap = useRef<HTMLDivElement>(null);
  const push = useRef<HTMLDivElement>(null);
  const copy = useRef<HTMLDivElement>(null);
  const ground = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ i: 0, sub: 0 });
  const [typed, setTyped] = useState<number | null>(0);
  const [mode, setMode] = useState<"stage" | "list" | null>(null);
  const [data, setData] = useState<Steps | null>(null);
  const dataRef = useRef<Steps | null>(null);

  // The steps (and their ~400 KB of captures) load once the page is idle, or on the first
  // scroll, whichever comes first; the first screen needs only the typed prompt.
  useEffect(() => {
    let done = false;
    const load = () => {
      if (done) return;
      done = true;
      import("./session-steps").then((m) => {
        dataRef.current = m;
        setData(m);
      });
    };
    // Safari has no requestIdleCallback: a timer stands in.
    const hasIdle = typeof window.requestIdleCallback === "function";
    const timer = hasIdle ? null : window.setTimeout(load, 1500);
    if (hasIdle) window.requestIdleCallback(load, { timeout: 2500 });
    window.addEventListener("scroll", load, { once: true, passive: true });
    return () => {
      done = true;
      if (timer) clearTimeout(timer);
      window.removeEventListener("scroll", load);
    };
  }, []);

  useEffect(() => {
    const mq = matchMedia("(min-width: 768px) and (min-height: 620px) and (prefers-reduced-motion: no-preference)");
    const set = () => setMode(mq.matches ? "stage" : "list");
    set();
    mq.addEventListener("change", set);
    return () => mq.removeEventListener("change", set);
  }, []);

  // Type the prompt once, shortly after load, at a human pace.
  useEffect(() => {
    if (mode !== "stage") return;
    let n = 0;
    let timer = window.setTimeout(function tick() {
      n++;
      setTyped(n);
      if (n < PROMPT.length) timer = window.setTimeout(tick, 34 + ((n * 7) % 5) * 9);
      else timer = window.setTimeout(() => setTyped(null), 700);
    }, 900);
    return () => clearTimeout(timer);
  }, [mode]);

  // Scroll drives the whole stage, all with transforms and one clip (no layout per frame):
  // 1. under the hero the box sits at the page's width with the window small inside it;
  // 2. as it sticks it grows to fill the screen, the window glides to the right half and the
  //    step copy appears on the left; 3. the steps play; 4. at the end it shrinks back.
  useEffect(() => {
    if (mode !== "stage") return;
    let raf = 0;
    let top0 = 0;
    let geo = { gw: 0, gh: 0, cw: 0, w1: 0, h1: 0, ratio: 0.7 };
    const smooth = (a: number, b: number, x: number) => {
      const t = clamp((x - a) / (b - a));
      return t * t * (3 - 2 * t);
    };
    const measure = () => {
      const el = wrap.current;
      const g = ground.current;
      const w = push.current;
      if (!el || !g || !w) return;
      top0 = el.getBoundingClientRect().top + window.scrollY;
      const gw = g.offsetWidth;
      const gh = g.offsetHeight;
      // The page content width: container-page is max 64rem with 24px gutters (16px on phones).
      const vw = document.documentElement.clientWidth; // without the scrollbar, like the CSS
      const gutter = vw <= 640 ? 32 : 48;
      const cw = Math.min(1024, vw) - gutter;
      // The window's layout width is its expanded width; smaller states are scaled from it.
      const ratio = w.offsetHeight / Math.max(1, w.offsetWidth) || 0.7;
      const w1 = Math.min(gw * 0.56, (gh - 64) / ratio);
      w.style.width = `${Math.round(w1)}px`;
      geo = { gw, gh, cw, w1, h1: w1 * ratio, ratio };
    };
    const update = () => {
      raf = 0;
      const el = wrap.current;
      const g = ground.current;
      const w = push.current;
      if (!el || !g || !w) return;
      const vh = window.innerHeight;
      const top = el.getBoundingClientRect().top;
      const intro = clamp(1 - top / Math.max(1, top0));
      const p = clamp(-top / Math.max(1, el.offsetHeight - vh));
      const e = smooth(0, 0.07, p) * (1 - smooth(0.93, 1, p));
      const { gw, gh, cw, w1, h1 } = geo;
      // The box: full width, clipped in to the page's width when not expanded.
      const inset = ((gw - cw) / 2) * (1 - e);
      g.style.clipPath = `inset(0 ${inset.toFixed(1)}px 0 ${inset.toFixed(1)}px round 20px)`;
      // The window: the page's full content width once it arrives (smaller while the hero is
      // still in view), or on the right half when expanded.
      const s0 = Number(getComputedStyle(el).getPropertyValue("--s0")) || 0.6;
      const w0 = cw * (s0 + (1 - s0) * intro);
      const scale = w0 / w1 + (1 - w0 / w1) * e;
      const x0 = (gw - w0) / 2;
      const x1 = gw * 0.4;
      const y0 = 40;
      const y1 = Math.max(32, (gh - h1) / 2);
      w.dataset.placed = "true";
      w.style.transform = `translate3d(${(x0 + (x1 - x0) * e).toFixed(1)}px, ${(y0 + (y1 - y0) * e).toFixed(1)}px, 0) scale(${scale.toFixed(4)})`;
      if (copy.current) {
        const o = smooth(0.55, 1, e);
        copy.current.style.opacity = String(o);
        copy.current.style.transform = `translate3d(${(-24 * (1 - o)).toFixed(1)}px, 0, 0)`;
        copy.current.style.visibility = o > 0.01 ? "visible" : "hidden";
      }
      g.style.setProperty("--ls-par", String(1 - intro));
      const d = dataRef.current;
      if (!d) return;
      const next = d.locate(clamp((p - 0.08) / 0.84));
      setPos((cur) => (cur.i === next.i && cur.sub === next.sub ? cur : next));
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    const onResize = () => {
      measure();
      onScroll();
    };
    measure();
    update();
    const ro = new ResizeObserver(onResize);
    if (ground.current) ro.observe(ground.current);
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onResize);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onResize);
    };
  }, [mode]);

  const goTo = (i: number) => {
    const el = wrap.current;
    if (!el) return;
    const span = el.offsetHeight - window.innerHeight;
    const q = (data?.STARTS[i] ?? 0) + 0.02;
    const y = el.getBoundingClientRect().top + window.scrollY + (0.08 + q * 0.84) * span;
    window.scrollTo({ top: y, behavior: "smooth" });
  };

  const STEPS = data?.STEPS ?? [FIRST];
  const step = STEPS[Math.min(pos.i, STEPS.length - 1)];
  const shot = step.shots[Math.min(pos.sub, step.shots.length - 1)];
  const theme = step.id === "themes" ? SHOWN_THEMES[pos.sub] : null;

  // Both layouts are in the HTML and CSS picks one (session.css), so phones paint their list at
  // once instead of after hydration; JS only drives the stage where the stage is shown.
  return (
    <>
      <div data-world="night" className="session-list-only">
        <SessionList steps={data?.STEPS ?? null} />
      </div>
      <section data-world="night" aria-label="Rylow, one task from start to finish" className="session-wrap" ref={wrap}>
        <div className="session-stage">
          <div className="session-ground" ref={ground}>
            <Landscape className="session-landscape absolute inset-0" />
            <div ref={copy} className="session-copy" style={{ opacity: 0, visibility: "hidden" }}>
              <ol className="session-steps" aria-label="Steps">
                {STEPS.map((x, i) => (
                  <li key={x.id}>
                    <button type="button" onClick={() => goTo(i)} aria-current={i === pos.i ? "step" : undefined} className="session-step">
                      {LABELS[x.id] ?? x.id}
                    </button>
                  </li>
                ))}
              </ol>
              <h2 className="session-title" aria-live="polite">
                <AnimatePresence mode="popLayout" initial={false}>
                  <CaptionLine key={step.id} title={step.title} muted={step.muted} />
                </AnimatePresence>
              </h2>
              <AnimatePresence mode="popLayout" initial={false}>
                {theme && (
                  <motion.p
                    key={theme.id}
                    className="session-theme-name"
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0, transition: { duration: 0.25 } }}
                    exit={{ opacity: 0, y: -6, transition: { duration: 0.15 } }}
                  >
                    {theme.name}
                  </motion.p>
                )}
              </AnimatePresence>
            </div>
            <div ref={push} className="session-push">
              <Window shot={shot} cam={step.cam} note={shot.note ?? step.note} typed={pos.i === 0 ? typed : null} />
            </div>
          </div>
        </div>
      </section>
    </>
  );
}

/** Phones and reduced motion: the same steps, stacked, each with its real frame cropped. */
/** Phones and reduced motion: headings render at once; the cropped frames fill in when loaded. */
function SessionList({ steps }: { steps: Step[] | null }) {
  const list = steps ?? STEP_ORDER.map((id) => ({ id, ...STEP_TEXT[id], compact: [] as Step["compact"] }));
  return (
    <section aria-label="Rylow, one task from start to finish" className="container-page mt-16">
      <ol className="flex flex-col gap-14">
        {list.map((s) => (
          <li key={s.id}>
            <h2 className="text-[1.5rem] leading-snug font-semibold tracking-[-0.025em] text-ink">
              {s.title} <span className="text-ink-3">{s.muted}</span>
            </h2>
            {s.id === "themes" && (
              <div className="mt-4 flex flex-wrap gap-1.5" aria-hidden="true">
                {SHOWN_THEMES.map((t) => (
                  <span key={t.id} className="size-5 rounded-full shadow-[0_0_0_1px_var(--line-strong)]" style={{ background: `linear-gradient(135deg, ${t.bg} 0 52%, ${t.accent} 52%)` }} />
                ))}
              </div>
            )}
            <div className="mt-5 flex min-h-12 flex-col gap-2">
              {!steps && <div className="session-crop h-24 animate-none" aria-hidden="true" />}
              {s.compact.map((c, k) => {
                const dark = c.frame.forceDark || !c.frame.light;
                const crop = (frame: Frame, theme: "dark" | "light") => (
                  <Screen frame={frame} theme={theme} ground={c.frame.ground} fromRow={c.fromRow} rows={c.rows} fromCol={c.fromCol} cols={c.cols} />
                );
                return (
                  // biome-ignore lint/suspicious/noArrayIndexKey: crops of one step, fixed order
                  <div key={k} className={`session-crop term-fit ${dark ? "session-crop-dark" : ""}`} style={c.frame.ground ? { background: c.frame.ground.bg } : undefined}>
                    {dark || !c.frame.light ? (
                      crop(c.frame.dark, "dark")
                    ) : (
                      <>
                        <div className="only-dark">{crop(c.frame.dark, "dark")}</div>
                        <div className="only-light">{crop(c.frame.light, "light")}</div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
