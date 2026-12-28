// The session's steps and their real frames (see session.tsx). Loaded lazily: the first screen
// only needs the "typed" frame, so this module and its captures stay out of the initial bundle.
import type { Frame } from "@/components/terminal/screen";
import heroDark from "@/data/frames/hero-dark.json";
import heroLight from "@/data/frames/hero-light.json";
import models from "@/data/frames/models.json";
import narrowDark from "@/data/frames/narrow-dark.json";
import narrowLight from "@/data/frames/narrow-light.json";
import themeFrames from "@/data/frames/themes.json";
import undoDark from "@/data/frames/undo-dark.json";
import undoLight from "@/data/frames/undo-light.json";
import { SHOWN_THEMES } from "@/data/themes";
import { STEP_TEXT } from "./session-text";

type Set = Record<string, Frame>;
const hd = heroDark as unknown as Set;
const hl = heroLight as unknown as Set;
const ud = undoDark as unknown as Set;
const ul = undoLight as unknown as Set;
const nd = narrowDark as unknown as Set;
const nl = narrowLight as unknown as Set;
const md = models as unknown as Set;
const tf = themeFrames as unknown as Set;


export type Note = { find: string; text: string; side?: "left" };
export type Shot = { dark: Frame; light?: Frame; ground?: { bg: string; fg: string }; forceDark?: boolean; note?: Note };
export type Crop = { frame: Shot; fromRow: number; rows: number; fromCol?: number; cols?: number };
export type Step = {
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
const themeShots: Shot[] = SHOWN_THEMES.map((t) => ({ dark: padAboveInput(tf[t.id]), ground: { bg: t.bg, fg: t.fg }, forceDark: true }));
const MODEL_NOTES = {
  free: { find: "qwen/qwen3-coder:free", text: "free", side: "left" },
  local: { find: "qwen3-coder:30b", text: "on your machine", side: "left" },
  key: { find: "claude-sonnet-4-5", text: "your key", side: "left" },
} as const;
/**
 * The model (22 rows) and theme (24 rows) captures are shorter than the 30-row window. Rylow (fullscreen) pins the input to the
 * bottom of the terminal, so the missing rows go above the input box, as blank lines, not below it.
 */
function padAboveInput(f: Frame, rows = 30): Frame {
  if (f.rows >= rows) return f;
  const text = (i: number) => f.lines[i].map((r) => r.t).join("");
  let box = f.lines.length - 1;
  while (box > 0 && !text(box).trimStart().startsWith("╭")) box--;
  const blank = f.lines[box - 1];
  const fill = Array.from({ length: rows - f.rows }, () => blank);
  return { ...f, rows, lines: [...f.lines.slice(0, box), ...fill, ...f.lines.slice(box)] };
}

const modelShots: Shot[] = (["free", "local", "key"] as const).map((k) => ({ dark: padAboveInput(md[k]), forceDark: true, note: MODEL_NOTES[k] }));

// One real session, start to finish, plus the two things that make it yours. Every frame is a
// capture of the Rylow CLI (scripted demo model). Words: two-tone lines, the second muted.
export const STEPS: Step[] = [
  {
    id: "ask",
    ...STEP_TEXT.ask,
    shots: [pair(hd.typed, hl.typed)],
    cam: { s: 1, col: 46, row: 15 },
    weight: 1,
    compact: [{ frame: pair(nd.typed, nl.typed), fromRow: 26, rows: 4 }],
  },
  {
    id: "reads",
    ...STEP_TEXT.reads,
    shots: [pair(hd.working, hl.working)],
    cam: { s: 1.4, col: 0, row: 17 },
    weight: 1,
    compact: [{ frame: pair(nd.working, nl.working), fromRow: 8, rows: 9 }],
  },
  {
    id: "edit",
    ...STEP_TEXT.edit,
    shots: [pair(hd["approval-edit"], hl["approval-edit"])],
    cam: { s: 1.3, col: 0, row: 23 },
    note: { find: "return token.exp <= now;", text: "one character" },
    weight: 1,
    compact: [{ frame: pair(nd["approval-edit"], nl["approval-edit"]), fromRow: 18, rows: 11 }],
  },
  {
    id: "command",
    ...STEP_TEXT.command,
    shots: [pair(hd["approval-shell"], hl["approval-shell"])],
    cam: { s: 1.3, col: 0, row: 23 },
    note: { find: "in ~/projects/api", text: "where it runs" },
    weight: 1,
    compact: [{ frame: pair(nd.done, nl.done), fromRow: 20, rows: 9 }],
  },
  {
    id: "checks",
    ...STEP_TEXT.checks,
    shots: [pair(hd.done, hl.done)],
    cam: { s: 1.15, col: 0, row: 18 },
    note: { find: "Tests  12 passed (12)", text: "all green" },
    weight: 1,
    compact: [{ frame: pair(hd.done, hl.done), fromRow: 15, rows: 6, cols: 46 }],
  },
  {
    id: "undo",
    ...STEP_TEXT.undo,
    shots: [pair(ud["undo-confirm"], ul["undo-confirm"]), pair(ud.undone, ul.undone)],
    cam: { s: 1.3, col: 0, row: 24 },
    note: { find: "Restored 1 file. src/auth.ts", text: "back as it was" },
    weight: 1.4,
    compact: [{ frame: pair(ud.undone, ul.undone), fromRow: 23, rows: 3, cols: 46 }],
  },
  {
    id: "themes",
    ...STEP_TEXT.themes,
    shots: themeShots,
    cam: { s: 1, col: 46, row: 15 },
    weight: 2.2,
    compact: [{ frame: themeShots[0], fromRow: 9, rows: 8, cols: 46 }],
  },
  {
    id: "models",
    ...STEP_TEXT.models,
    shots: modelShots,
    cam: { s: 1, col: 46, row: 15 },
    weight: 1.4,
    compact: modelShots.map((m) => ({ frame: m, fromRow: 29, rows: 1, fromCol: 46, cols: 46 })),
  },
];

export const TOTAL = STEPS.reduce((n, s) => n + s.weight, 0);
export const STARTS = STEPS.reduce<number[]>((acc, s, i) => [...acc, i === 0 ? 0 : acc[i - 1] + STEPS[i - 1].weight / TOTAL], []);

export function locate(p: number) {
  let i = STEPS.length - 1;
  while (i > 0 && p < STARTS[i]) i--;
  const span = STEPS[i].weight / TOTAL;
  const local = Math.min(0.999, Math.max(0, (p - STARTS[i]) / span));
  return { i, sub: Math.floor(local * STEPS[i].shots.length) };
}
