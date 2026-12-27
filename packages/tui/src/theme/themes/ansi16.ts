import type { Theme } from "../tokens.js";

/**
 * Secondary text (muted, subtle, placeholders, comments) names a color slot
 * instead of the SGR dim attribute: many terminals ignore dim, and then the
 * text would look like primary text. Dark themes use ANSI white (light gray),
 * light themes ANSI bright black (mid gray).
 *
 * Overrides used at 16-color depth or less. Hex palettes quantize badly to the
 * 16 ANSI slots (several tokens collapse into one color), so the important
 * tokens name an ANSI color directly. The terminal's own palette then decides
 * the exact shade, which keeps contrast right on any terminal theme.
 */
export const ANSI16_BASE: NonNullable<Theme["ansi16"]> = {
  accent: { fg: "magenta", bold: true },
  "border.focus": { fg: "magenta" },
  "border.default": { fg: "brightBlack" },
  border: { fg: "brightBlack" },
  "prompt.symbol": { fg: "magenta", bold: true },
  "prompt.placeholder": { fg: "white" },
  "role.user": { fg: "cyan", bold: true },
  spinner: { fg: "magenta" },
  "text.muted": { fg: "white" },
  "text.subtle": { fg: "white" },
  "status.text": { fg: "white" },
  "tool.args": { fg: "white" },
  "tool.queued": { fg: "white" },
  "role.reasoning": { fg: "white", italic: true },
  success: { fg: "green" },
  warning: { fg: "yellow" },
  error: { fg: "red", bold: true },
  "tool.running": { fg: "cyan", bold: true },
  "tool.success": { fg: "green" },
  "tool.error": { fg: "red", bold: true },
  "tool.approval": { fg: "yellow", bold: true },
  "status.mode.plan": { fg: "brightBlue", bold: true },
  "status.mode.ask": { fg: "white" },
  "status.mode.auto-edit": { fg: "yellow", bold: true },
  "status.mode.auto": { fg: "magenta", bold: true },
  "status.mode.yolo": { fg: "red", bold: true, inverse: true },
  "risk.r0": { fg: "green" },
  "risk.r1": { fg: "cyan" },
  "risk.r2": { fg: "yellow", bold: true },
  "risk.r3": { fg: "red", bold: true, inverse: true },
  "status.segment.ctx.ok": { fg: "green" },
  "status.segment.ctx.warn": { fg: "yellow", bold: true },
  "status.segment.ctx.crit": { fg: "red", bold: true, inverse: true },
  "diff.add.bg": {},
  "diff.del.bg": {},
  "diff.add.word.bg": { inverse: true },
  "diff.del.word.bg": { inverse: true },
  "md.path": { dim: true, underline: true },
  "diff.add": { fg: "green" },
  "diff.del": { fg: "red" },
  "md.heading": { fg: "magenta", bold: true },
  "md.link": { fg: "cyan", underline: true },
  "md.code": { fg: "cyan" },
  "syntax.keyword": { fg: "magenta" },
  "syntax.string": { fg: "green" },
  "syntax.number": { fg: "yellow" },
  "syntax.comment": { fg: "white", italic: true },
  "syntax.function": { fg: "brightBlue" },
  "syntax.type": { fg: "yellow" },
  "syntax.variable": {},
  "syntax.punctuation": { fg: "white" },
};

/**
 * 16-color overrides for light themes: avoid bright yellow/cyan/green on white
 * and prefer dark readable hues plus dim attributes.
 */
export const ANSI16_LIGHT: NonNullable<Theme["ansi16"]> = {
  accent: { fg: "magenta", bold: true },
  "border.focus": { fg: "magenta" },
  "border.default": { fg: "brightBlack" },
  border: { fg: "brightBlack" },
  "prompt.symbol": { fg: "magenta", bold: true },
  "prompt.placeholder": { fg: "brightBlack" },
  "role.user": { fg: "blue", bold: true },
  spinner: { fg: "magenta" },
  "text.muted": { fg: "brightBlack" },
  "text.subtle": { fg: "brightBlack" },
  "status.text": { fg: "brightBlack" },
  "tool.args": { fg: "brightBlack" },
  "tool.queued": { fg: "brightBlack" },
  "role.reasoning": { fg: "brightBlack", italic: true },
  success: { fg: "green", bold: true },
  warning: { fg: "red" },
  error: { fg: "red", bold: true },
  "tool.running": { fg: "blue", bold: true },
  "tool.success": { fg: "green", bold: true },
  "tool.error": { fg: "red", bold: true },
  "tool.approval": { fg: "red", bold: true },
  "status.mode.plan": { fg: "blue", bold: true },
  "status.mode.ask": { fg: "brightBlack" },
  "status.mode.auto-edit": { fg: "blue", bold: true },
  "status.mode.auto": { fg: "magenta", bold: true },
  "status.mode.yolo": { fg: "red", bold: true, inverse: true },
  "risk.r0": { fg: "green" },
  "risk.r1": { fg: "blue" },
  "risk.r2": { fg: "magenta", bold: true },
  "risk.r3": { fg: "red", bold: true, inverse: true },
  "status.segment.ctx.ok": { fg: "green" },
  "status.segment.ctx.warn": { fg: "magenta", bold: true },
  "status.segment.ctx.crit": { fg: "red", bold: true, inverse: true },
  "diff.add.bg": {},
  "diff.del.bg": {},
  "diff.add.word.bg": { inverse: true },
  "diff.del.word.bg": { inverse: true },
  "md.path": { dim: true, underline: true },
  "diff.add": { fg: "green", bold: true },
  "diff.del": { fg: "red", bold: true },
  "md.heading": { fg: "magenta", bold: true },
  "md.link": { fg: "blue", underline: true },
  "md.code": { fg: "blue" },
  "syntax.keyword": { fg: "magenta" },
  "syntax.string": { fg: "green" },
  "syntax.number": { fg: "blue" },
  "syntax.comment": { fg: "brightBlack", italic: true },
  "syntax.function": { fg: "blue" },
  "syntax.type": { fg: "magenta" },
  "syntax.variable": {},
  "syntax.punctuation": { fg: "brightBlack" },
};

/**
 * 256-color overrides for the diff row backgrounds of dark themes. The tints are
 * so close to gray that they would both quantize to the same gray step; the
 * dark green and dark red cube colors keep added and removed rows apart.
 */
export const ANSI256_DARK: NonNullable<Theme["ansi256"]> = {
  "diff.add.bg": { bg: "#005f00" },
  "diff.add.word.bg": { bg: "#008700" },
  "diff.del.bg": { bg: "#5f0000" },
  "diff.del.word.bg": { bg: "#870000" },
};

/** The same for light themes: pale green and pale red, apart from the near-white panels. */
export const ANSI256_LIGHT: NonNullable<Theme["ansi256"]> = {
  "diff.add.bg": { bg: "#d7ffd7" },
  "diff.add.word.bg": { bg: "#87d787" },
  "diff.del.bg": { bg: "#ffd7d7" },
  "diff.del.word.bg": { bg: "#ff8787" },
};
