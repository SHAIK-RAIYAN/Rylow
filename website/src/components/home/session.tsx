"use client";

import { type CSSProperties, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Landscape } from "@/components/landscape/landscape";
import { type Frame, Screen, TERMINAL_THEME } from "@/components/terminal/screen";
import heroDark from "@/data/frames/hero-dark.json";
import heroLight from "@/data/frames/hero-light.json";
import models from "@/data/frames/models.json";
import narrowDark from "@/data/frames/narrow-dark.json";
import narrowLight from "@/data/frames/narrow-light.json";
import themeFrames from "@/data/frames/themes.json";
import undoDark from "@/data/frames/undo-dark.json";
import undoLight from "@/data/frames/undo-light.json";
import { SHOWN_THEMES } from "@/data/themes";
import "./session.css";

type Set = Record<string, Frame>;
const hd = heroDark as unknown as Set;
const hl = heroLight as unknown as Set;
const ud = undoDark as unknown as Set;
const ul = undoLight as unknown as Set;
const nd = narrowDark as unknown as Set;
const nl = narrowLight as unknown as Set;
const md = models as unknown as Set;
const tf = themeFrames as unknown as Set;

const COLS = 92;
const ROWS = 30;
const PROMPT = "fix the failing test in src/auth.ts";
const PROMPT_COL = 4; // "│ > " comes first on the prompt row
const PROMPT_ROW = 27;

type Note = { find: string; text: string; side?: "left" };
type Shot = { dark: Frame; light?: Frame; ground?: { bg: string; fg: string }; forceDark?: boolean; note?: Note };
type Crop = { frame: Shot; fromRow: number; rows: number; fromCol?: number; cols?: number };
type Step = {
  id: string;
  title: string;
  muted: string;
  /** Frames this step shows, in order across its share of the scroll. */
  shots: Shot[];
  /** Camera: scale and the cell (col, row) it centres on; col 0 pins the left edge, so a zoom
   *  crops only the empty right side of the screen, never words. */
  cam: { s: number; col: number; row: number };
  note?: Note;
  weight: number;
  /** The compact (phone / reduced motion) version: real frames cropped to 46 columns. */
  compact: Crop[];
};

const pair = (d: Frame, l?: Frame): Shot => ({ dark: d, light: l });
const themeShots: Shot[] = SHOWN_THEMES.map((t) => ({ dark: tf[t.id], ground: { bg: t.bg, fg: t.fg }, forceDark: true }));
const MODEL_NOTES = {
  free: { find: "qwen/qwen3-coder:free", text: "free", side: "left" },
  local: { find: "qwen3-coder:30b", text: "on your machine", side: "left" },
  key: { find: "claude-sonnet-4-5", text: "your key", side: "left" },
} as const;
const modelShots: Shot[] = (["free", "local", "key"] as const).map((k) => ({ dark: md[k], forceDark: true, note: MODEL_NOTES[k] }));

// One real session, start to finish, plus the two things that make it yours. Every frame is a
// capture of the Rylow CLI (scripted demo model). Words: two-tone lines, the second muted.
const STEPS: Step[] = [
  {
    id: "ask",
    title: "Ask in plain words.",
    muted: "Rylow reads your project and gets to work.",
    shots: [pair(hd.typed, hl.typed)],
    cam: { s: 1, col: 46, row: 15 },
    weight: 1,
    compact: [{ frame: pair(nd.typed, nl.typed), fromRow: 26, rows: 4 }],
  },
  {
    id: "reads",
    title: "It reads your code first.",
    muted: "Then it tells you what it found.",
    shots: [pair(hd.working, hl.working)],
    cam: { s: 1.4, col: 0, row: 17 },
    weight: 1,
    compact: [{ frame: pair(nd.working, nl.working), fromRow: 8, rows: 9 }],
  },
  {
    id: "edit",
    title: "Every edit waits for your yes.",
    muted: "You see the exact change first.",
    shots: [pair(hd["approval-edit"], hl["approval-edit"])],
    cam: { s: 1.3, col: 0, row: 23 },
    note: { find: "return token.exp <= now;", text: "one character" },
    weight: 1,
    compact: [{ frame: pair(nd["approval-edit"], nl["approval-edit"]), fromRow: 18, rows: 11 }],
  },
  {
    id: "command",
    title: "Commands ask too.",
    muted: "What will run, and where, before it runs.",
    shots: [pair(hd["approval-shell"], hl["approval-shell"])],
    cam: { s: 1.3, col: 0, row: 23 },
    note: { find: "in ~/projects/api", text: "where it runs" },
    weight: 1,
    compact: [{ frame: pair(nd.done, nl.done), fromRow: 20, rows: 9 }],
  },
  {
    id: "checks",
    title: "It checks its own work.",
    muted: "Tests run, then it tells you what changed.",
    shots: [pair(hd.done, hl.done)],
    cam: { s: 1.15, col: 0, row: 18 },
    note: { find: "Tests  12 passed (12)", text: "all green" },
    weight: 1,
    compact: [{ frame: pair(hd.done, hl.done), fromRow: 15, rows: 6, cols: 46 }],
  },
  {
    id: "undo",
    title: "Changed your mind?",
    muted: "/undo puts your files back.",
    shots: [pair(ud["undo-confirm"], ul["undo-confirm"]), pair(ud.undone, ul.undone)],
    cam: { s: 1.3, col: 0, row: 24 },
    note: { find: "Restored 1 file. src/auth.ts", text: "back as it was" },
    weight: 1.4,
    compact: [{ frame: pair(ud.undone, ul.undone), fromRow: 23, rows: 3, cols: 46 }],
  },
  {
    id: "themes",
    title: "Make it yours.",
    muted: "21 themes, dark and light.",
    shots: themeShots,
    cam: { s: 1, col: 46, row: 15 },
    weight: 2.2,
    compact: [{ frame: themeShots[0], fromRow: 9, rows: 8, cols: 46 }],
  },
  {
    id: "models",
    title: "Bring any model.",
    muted: "Free, local, or your own key.",
    shots: modelShots,
    cam: { s: 1, col: 46, row: 15 },
    weight: 1.4,
    compact: modelShots.map((m) => ({ frame: m, fromRow: 21, rows: 1, fromCol: 46, cols: 46 })),
  },
];

const TOTAL = STEPS.reduce((n, s) => n + s.weight, 0);
const STARTS = STEPS.reduce<number[]>((acc, s, i) => [...acc, i === 0 ? 0 : acc[i - 1] + STEPS[i - 1].weight / TOTAL], []);

function locate(p: number) {
  let i = STEPS.length - 1;
  while (i > 0 && p < STARTS[i]) i--;
  const span = STEPS[i].weight / TOTAL;
  const local = Math.min(0.999, Math.max(0, (p - STARTS[i]) / span));
  return { i, sub: Math.floor(local * STEPS[i].shots.length) };
}

function anchor(frame: Frame, find: string) {
  for (let y = 0; y < frame.lines.length; y++) {
    const at = frame.lines[y].map((r) => r.t).join("").indexOf(find);
    if (at >= 0) return { row: y, col: at, end: at + find.length };
  }
  return null;
}

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));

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

  const dark = shot.forceDark;
  const a = note ? anchor(shot.dark, note.find) : null;
  const cell = (c: number) => `calc(var(--term-cell) * ${c})`;
  const line = (r: number) => `calc(var(--term-line) * ${r})`;
  const screen = (frame: Frame, theme: "dark" | "light") => {
    const ground = shot.ground ?? TERMINAL_THEME[theme];
    return (
      <div className="session-screen" style={{ background: ground.bg }}>
        <Screen frame={frame} theme={theme} ground={shot.ground} />
        {/* Typing intro: the prompt row is uncovered one character at a time, cursor after it. */}
        {typed !== null && typed < PROMPT.length && (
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
          {shot.light && !dark ? (
            <>
              <div className="only-dark">{screen(shot.dark, "dark")}</div>
              <div className="only-light">{screen(shot.light, "light")}</div>
            </>
          ) : (
            screen(shot.dark, "dark")
          )}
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
 * The page's one subject (DIRECTION.md): a real Rylow session carried down the page. It starts
 * small under the hero and types its prompt; scrolling pushes it in to full size, it sticks
 * (CSS sticky, native scroll, nothing hijacked) and each step of the scroll advances the session,
 * the camera easing to the part the step is about. Phones and reduced motion get the same steps
 * as a list of real frames cropped to 46 columns.
 */
export function Session() {
  const wrap = useRef<HTMLDivElement>(null);
  const push = useRef<HTMLDivElement>(null);
  const caption = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ i: 0, sub: 0 });
  const [typed, setTyped] = useState<number | null>(0);
  const [mode, setMode] = useState<"stage" | "list" | null>(null);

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

  // Scroll drives three things: the push-in before the stage sticks, the caption's arrival,
  // and which step and frame show once it has.
  useEffect(() => {
    if (mode !== "stage") return;
    let raf = 0;
    let top0 = 0;
    const measure = () => {
      const el = wrap.current;
      if (!el) return;
      top0 = el.getBoundingClientRect().top + window.scrollY;
    };
    const update = () => {
      raf = 0;
      const el = wrap.current;
      if (!el) return;
      const vh = window.innerHeight;
      const top = el.getBoundingClientRect().top;
      const intro = clamp(1 - top / Math.max(1, top0));
      const p = clamp(-top / Math.max(1, el.offsetHeight - vh));
      // Push-in: whole and small under the hero, full size when the stage sticks.
      const s0 = Number(getComputedStyle(el).getPropertyValue("--s0")) || 0.6;
      if (push.current) push.current.style.transform = `scale(${s0 + (1 - s0) * intro})`;
      if (caption.current) caption.current.style.opacity = String(clamp(intro * 4 - 3));
      const next = locate(p);
      setPos((cur) => (cur.i === next.i && cur.sub === next.sub ? cur : next));
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    measure();
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", () => {
      measure();
      onScroll();
    });
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", onScroll);
    };
  }, [mode]);

  const goTo = (i: number) => {
    const el = wrap.current;
    if (!el) return;
    const span = el.offsetHeight - window.innerHeight;
    const y = el.getBoundingClientRect().top + window.scrollY + (STARTS[i] + 0.02) * span;
    window.scrollTo({ top: y, behavior: "smooth" });
  };

  if (mode === "list") return <SessionList />;

  const step = STEPS[pos.i];
  const shot = step.shots[Math.min(pos.sub, step.shots.length - 1)];
  const theme = step.id === "themes" ? SHOWN_THEMES[pos.sub] : null;

  return (
    <section aria-label="Rylow, one task from start to finish" className="session-wrap" ref={wrap}>
      <div className="session-stage">
        <div className="container-page flex h-full flex-col">
          <div ref={caption} className="session-caption" style={{ opacity: 0 }}>
            <h2 className="session-title" aria-live="polite">
              <span key={step.id} className="session-title-in">
                {step.title} <span className="text-ink-3">{step.muted}</span>
              </span>
            </h2>
            <ol className="session-rail" aria-label="Steps">
              {STEPS.map((s, i) => (
                <li key={s.id}>
                  <button type="button" onClick={() => goTo(i)} aria-label={s.title} aria-current={i === pos.i ? "step" : undefined} className="session-tick" />
                </li>
              ))}
            </ol>
          </div>
          <div className="session-ground">
            <Landscape className="absolute inset-0" />
            {theme && (
              <p className="session-theme-name" key={theme.id}>
                {theme.name}
              </p>
            )}
            <div ref={push} className="session-push">
              <Window shot={shot} cam={step.cam} note={shot.note ?? step.note} typed={pos.i === 0 ? typed : null} />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/** Phones and reduced motion: the same steps, stacked, each with its real frame cropped. */
function SessionList() {
  return (
    <section aria-label="Rylow, one task from start to finish" className="container-page mt-16">
      <ol className="flex flex-col gap-14">
        {STEPS.map((s) => (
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
            <div className="mt-5 flex flex-col gap-2">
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
