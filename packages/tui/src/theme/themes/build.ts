import { contrastRatio, ensureContrast, mixHex } from "../color-math.js";
import { parseHex, rgbTo256 } from "../palette.js";
import type { Theme, ThemeCredit, TokenName, TokenStyle } from "../tokens.js";
import { ANSI16_BASE, ANSI16_LIGHT, ANSI256_DARK, ANSI256_LIGHT } from "./ansi16.js";

/**
 * The published colors of a terminal/editor color scheme, in the roles every
 * scheme has. `defineTheme` maps them onto Rylow's semantic tokens. A color
 * that would not read (WCAG AA, 4.5:1) on the theme's own surfaces, or on a
 * plain black or white terminal, is moved toward white or black by the least
 * amount that makes it read; colors that already read are used as published.
 */
export interface ThemeSpec {
  name: string;
  displayName: string;
  appearance: "dark" | "light";
  credit: ThemeCredit;
  /** Main background, and the quieter and louder surfaces (derived from bg and fg when absent). */
  bg: string;
  panel?: string | undefined;
  elevated?: string | undefined;
  selection?: string | undefined;
  /** Text, and its two quieter steps (derived when absent). */
  fg: string;
  muted?: string | undefined;
  subtle?: string | undefined;
  border?: string | undefined;
  /** Syntax comments (the scheme's comment color; defaults to subtle). */
  comment?: string | undefined;
  /** The brand color of the scheme, and the second stop of the wordmark gradient. */
  accent: string;
  accent2: string;
  red: string;
  green: string;
  yellow: string;
  blue: string;
  magenta: string;
  cyan: string;
  orange: string;
}

/** Minimum ratios: text, muted text, subtle text and borders, colored text. */
const MIN_TEXT = 7;
const MIN_MUTED = 5.2;
const MIN_SUBTLE = 4.6;
const MIN_COLOR = 4.6;
/** After 256-color quantization (the existing test asks 4.0). */
const MIN_QUANT = 4.1;
/** On selection rows and elevated cards. */
const MIN_LOUD = 4.55;

function distinct256(color: string, others: readonly string[], toward: string): string {
  const idx = (c: string): number => {
    const rgb = parseHex(c);
    return rgb ? rgbTo256(rgb.r, rgb.g, rgb.b) : -1;
  };
  const taken = new Set(others.map(idx));
  if (!taken.has(idx(color))) return color;
  for (let i = 1; i <= 40; i++) {
    const next = mixHex(color, toward, i / 40);
    if (!taken.has(idx(next))) return next;
  }
  return color;
}

export function defineTheme(spec: ThemeSpec): Theme {
  const dark = spec.appearance === "dark";
  const toward = dark ? "#ffffff" : "#000000";
  const term = dark ? "#000000" : "#ffffff";
  const { bg, fg } = spec;
  const panel = spec.panel ?? mixHex(bg, fg, dark ? 0.06 : 0.045);
  const elevated = spec.elevated ?? mixHex(bg, fg, dark ? 0.11 : 0.08);
  const selection = spec.selection ?? mixHex(bg, spec.accent, dark ? 0.28 : 0.18);
  const quant = { against: term, min: MIN_QUANT };
  /** Reads at `min` on the main surfaces and at AA on the louder ones (selection rows, cards). */
  const fit = (
    c: string,
    min: number,
    against: readonly string[] = [bg, panel, term],
    loud: readonly string[] = [selection, elevated],
  ): string =>
    ensureContrast(ensureContrast(c, { against, min, toward, quant }), {
      against: loud,
      min: MIN_LOUD,
      toward,
    });

  const text = fit(fg, MIN_TEXT);
  const muted = fit(spec.muted ?? mixHex(fg, bg, 0.25), MIN_MUTED, [bg, panel, term], []);
  let subtle = fit(spec.subtle ?? mixHex(fg, bg, 0.42), MIN_SUBTLE, [bg, panel, term], []);
  // text > muted > subtle, whatever the published colors were.
  if (contrastRatio(subtle, bg) >= contrastRatio(muted, bg)) {
    subtle = fit(mixHex(muted, bg, 0.3), MIN_SUBTLE, [bg, panel, term], []);
  }
  const border = fit(spec.border ?? mixHex(fg, bg, 0.5), MIN_SUBTLE, [bg, panel, term], []);
  const comment = fit(spec.comment ?? subtle, MIN_SUBTLE, [bg, panel, term], []);

  const c = (color: string): string => fit(color, MIN_COLOR);
  const accent = c(spec.accent);
  const accent2 = c(spec.accent2);
  const red = c(spec.red);
  const green = c(spec.green);
  const yellow = c(spec.yellow);
  const blue = c(spec.blue);
  const magenta = c(spec.magenta);
  const cyan = c(spec.cyan);
  const orange = c(spec.orange);

  // Diff rows: the scheme's green/red mixed into the background, so a tint always sits
  // in the palette's own hue family. The row text is lifted to read on its own tint.
  const tint = (hue: string, t: number): string => mixHex(bg, hue, dark ? t : t * 0.85);
  const addBg = tint(spec.green, 0.18);
  const addWordBg = tint(spec.green, 0.34);
  const delBg = tint(spec.red, 0.18);
  const delWordBg = tint(spec.red, 0.34);
  const onTint = (hue: string, tints: string[]): string =>
    ensureContrast(hue, { against: [...tints, bg, panel, term], min: MIN_COLOR, toward });
  const addFg = onTint(green, [addBg, addWordBg]);
  const delFg = onTint(red, [delBg, delWordBg]);

  const bold = (fgColor: string): TokenStyle => ({ fg: fgColor, bold: true });
  const tokens: Partial<Record<TokenName, TokenStyle>> = {
    text: { fg: text },
    "text.muted": { fg: muted },
    "text.subtle": { fg: subtle },
    "text.inverse": { fg: bg, bg: text },
    bg: { bg },
    "bg.panel": { bg: panel },
    "bg.elevated": { bg: elevated },
    "bg.selection": { bg: selection },
    border: { fg: border },
    "border.focus": { fg: accent },
    accent: bold(accent),
    "accent.secondary": { fg: accent2 },
    link: { fg: blue, underline: true },

    success: { fg: green },
    warning: { fg: yellow },
    error: bold(red),
    info: { fg: blue },

    "role.user": bold(accent),
    "role.assistant": bold(magenta),
    "role.reasoning": { fg: muted, italic: true },
    "role.system": { fg: muted },
    "role.subagent": bold(green),

    "prompt.symbol": bold(accent),
    "prompt.text": { fg: text },
    "prompt.placeholder": { fg: subtle },
    "prompt.cursor": { inverse: true },
    "prompt.chip": { fg: accent, bg: panel },

    "tool.queued": { fg: muted },
    "tool.running": bold(accent),
    "tool.approval": bold(yellow),
    "tool.success": { fg: green },
    "tool.error": bold(red),
    "tool.cancelled": { fg: subtle, strikethrough: true },
    "tool.name": bold(accent),
    "tool.args": { fg: muted },

    "risk.r0": { fg: green },
    "risk.r1": { fg: blue },
    "risk.r2": { fg: yellow },
    "risk.r3": bold(red),

    "diff.add": { fg: addFg },
    "diff.add.bg": { bg: addBg },
    "diff.add.word": bold(addFg),
    "diff.add.word.bg": { bg: addWordBg },
    "diff.del": { fg: delFg },
    "diff.del.bg": { bg: delBg },
    "diff.del.word": bold(delFg),
    "diff.del.word.bg": { bg: delWordBg },
    "diff.hunk": bold(blue),
    "diff.lineNumber": { fg: muted },
    "diff.context": { fg: text },

    "md.heading1": bold(accent),
    "md.heading2": bold(accent2),
    "md.heading3": bold(green),
    "md.bold": { bold: true },
    "md.italic": { italic: true },
    "md.code": { fg: cyan },
    "md.codeBlock.bg": { bg: panel },
    "md.quote": { fg: muted, italic: true },
    "md.listMarker": { fg: magenta },
    "md.hr": { fg: muted },
    "md.tableBorder": { fg: muted },
    "md.heading": bold(accent),
    "md.link": { fg: blue, underline: true },
    "md.path": { fg: muted, underline: true },
    "md.strike": { fg: muted, strikethrough: true },
    "syntax.keyword": { fg: magenta },
    "syntax.string": { fg: green },
    "syntax.number": { fg: orange },
    "syntax.comment": { fg: comment, italic: true },
    "syntax.function": { fg: blue },
    "syntax.type": { fg: yellow },
    "syntax.variable": { fg: text },
    "syntax.punctuation": { fg: muted },
    spinner: { fg: accent },
    "border.default": { fg: subtle },

    "status.bg": { bg: panel },
    "status.text": { fg: muted },
    "status.segment.model": bold(accent),
    "status.segment.mode": { fg: accent2 },
    "status.mode.plan": bold(blue),
    "status.mode.ask": { fg: muted },
    "status.mode.auto-edit": bold(yellow),
    "status.mode.auto": bold(orange),
    "status.mode.yolo": bold(red),
    "status.segment.ctx.ok": { fg: green },
    "status.segment.ctx.warn": { fg: yellow },
    "status.segment.ctx.crit": bold(red),
    "status.segment.cost": { fg: muted },
    "status.segment.git": { fg: blue },

    "gauge.fill": { fg: green },
    "gauge.empty": { fg: subtle },
  };

  // 256 colors: near-gray surfaces and tints quantize onto one gray step. The diff rows
  // take the cube's green and red; surfaces that would land on the same step as their
  // neighbour are nudged apart.
  const panel256 = distinct256(panel, [bg], text);
  const elevated256 = distinct256(elevated, [bg, panel256], text);
  const selection256 = distinct256(selection, [bg, panel256, elevated256], text);
  const ansi256: NonNullable<Theme["ansi256"]> = { ...(dark ? ANSI256_DARK : ANSI256_LIGHT) };
  if (panel256 !== panel) {
    ansi256["bg.panel"] = { bg: panel256 };
    ansi256["status.bg"] = { bg: panel256 };
    ansi256["md.codeBlock.bg"] = { bg: panel256 };
  }
  if (elevated256 !== elevated) ansi256["bg.elevated"] = { bg: elevated256 };
  if (selection256 !== selection) ansi256["bg.selection"] = { bg: selection256 };

  return {
    name: spec.name,
    displayName: spec.displayName,
    version: 1,
    appearance: spec.appearance,
    credit: spec.credit,
    ansi16: dark ? ANSI16_BASE : ANSI16_LIGHT,
    ansi256,
    palette: {
      bg,
      panel,
      text,
      muted,
      subtle,
      accent,
      accent2,
      red,
      green,
      yellow,
      blue,
      magenta,
      cyan,
      orange,
    },
    tokens,
  };
}
