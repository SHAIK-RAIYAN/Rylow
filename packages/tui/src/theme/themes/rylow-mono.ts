import type { Theme } from "../tokens.js";

export const rylowMonoTheme: Theme = {
  name: "rylow-mono",
  displayName: "Rylow Monochrome",
  version: 1,
  appearance: "auto",
  palette: {},
  tokens: {
    accent: { bold: true },
    "accent.secondary": { bold: true },
    error: { bold: true, underline: true },
    warning: { bold: true },
    success: { bold: true },
    info: { dim: true },

    "text.muted": { dim: true },
    "text.subtle": { dim: true },
    "text.inverse": { inverse: true },

    "role.user": { bold: true },
    "role.assistant": { bold: true },
    "role.reasoning": { italic: true },

    "prompt.symbol": { bold: true },
    "prompt.cursor": { inverse: true },

    "tool.running": { bold: true },
    "tool.error": { bold: true, underline: true },
    "tool.cancelled": { strikethrough: true },
    "tool.name": { bold: true },

    "risk.r3": { bold: true, underline: true },

    "diff.add": { bold: true },
    "diff.del": { strikethrough: true },
    "diff.add.word.bg": { underline: true },
    "diff.del.word.bg": { underline: true },
    "diff.hunk": { bold: true, underline: true },

    "md.heading1": { bold: true, underline: true },
    "md.heading2": { bold: true },
    "md.heading3": { bold: true },
    "md.bold": { bold: true },
    "md.italic": { italic: true },
    "md.code": { underline: true },
    "md.heading": { bold: true },
    "md.link": { underline: true },
    "md.path": { dim: true, underline: true },
    "md.strike": { strikethrough: true },

    "syntax.keyword": { bold: true },
    "syntax.comment": { dim: true, italic: true },
    "syntax.string": { italic: true },
    "syntax.punctuation": { dim: true },

    "border.default": { dim: true },
    spinner: { bold: true },

    "status.mode.plan": { bold: true },
    "status.mode.auto-edit": { bold: true },
    "status.mode.auto": { bold: true },
    "status.mode.yolo": { bold: true, underline: true },

    "status.segment.ctx.crit": { bold: true, underline: true },
  },
};
