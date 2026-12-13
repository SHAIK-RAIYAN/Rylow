import type { Theme } from "../tokens.js";

/**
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
  "role.user": { fg: "magenta", bold: true },
  spinner: { fg: "magenta" },
  "text.muted": { fg: "brightBlack" },
  "text.subtle": { fg: "brightBlack" },
  success: { fg: "green" },
  warning: { fg: "yellow" },
  error: { fg: "red", bold: true },
  "tool.running": { fg: "cyan", bold: true },
  "tool.success": { fg: "green" },
  "tool.error": { fg: "red", bold: true },
  "tool.approval": { fg: "yellow", bold: true },
  "status.mode.plan": { fg: "blue", bold: true },
  "status.mode.ask": {},
  "status.mode.auto-edit": { fg: "yellow", bold: true },
  "status.mode.auto": { fg: "yellow", bold: true },
  "status.mode.yolo": { fg: "red", bold: true },
  "diff.add": { fg: "green" },
  "diff.del": { fg: "red" },
  "md.heading": { fg: "magenta", bold: true },
  "md.link": { fg: "cyan", underline: true },
  "md.code": { fg: "cyan" },
  "syntax.keyword": { fg: "magenta" },
  "syntax.string": { fg: "green" },
  "syntax.number": { fg: "yellow" },
  "syntax.comment": { fg: "brightBlack", italic: true },
  "syntax.function": { fg: "blue" },
  "syntax.type": { fg: "yellow" },
  "syntax.variable": {},
  "syntax.punctuation": { fg: "brightBlack" },
};
