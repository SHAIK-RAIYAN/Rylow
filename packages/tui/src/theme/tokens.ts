/** Every semantic token a theme can style. */
export const TOKEN_NAMES = [
  "text",
  "text.muted",
  "text.subtle",
  "text.inverse",
  "bg",
  "bg.panel",
  "bg.elevated",
  "bg.selection",
  "border",
  "border.focus",
  "accent",
  "accent.secondary",
  "link",
  "success",
  "warning",
  "error",
  "info",
  "role.user",
  "role.assistant",
  "role.reasoning",
  "role.system",
  "role.subagent",
  "prompt.symbol",
  "prompt.text",
  "prompt.placeholder",
  "prompt.cursor",
  "prompt.chip",
  "tool.queued",
  "tool.running",
  "tool.approval",
  "tool.success",
  "tool.error",
  "tool.cancelled",
  "tool.name",
  "tool.args",
  "risk.r0",
  "risk.r1",
  "risk.r2",
  "risk.r3",
  "diff.add",
  "diff.add.bg",
  "diff.add.word",
  "diff.add.word.bg",
  "diff.del",
  "diff.del.bg",
  "diff.del.word",
  "diff.del.word.bg",
  "diff.hunk",
  "diff.lineNumber",
  "diff.context",
  "md.heading1",
  "md.heading2",
  "md.heading3",
  "md.bold",
  "md.italic",
  "md.code",
  "md.codeBlock.bg",
  "md.quote",
  "md.listMarker",
  "md.hr",
  "md.tableBorder",
  "status.bg",
  "status.text",
  "status.segment.model",
  "status.segment.mode",
  "status.mode.plan",
  "status.mode.ask",
  "status.mode.auto-edit",
  "status.mode.auto",
  "status.mode.yolo",
  "status.segment.ctx.ok",
  "status.segment.ctx.warn",
  "status.segment.ctx.crit",
  "status.segment.cost",
  "status.segment.git",
  "gauge.fill",
  "gauge.empty",
  "md.heading",
  "md.link",
  "md.path",
  "md.strike",
  "syntax.keyword",
  "syntax.string",
  "syntax.number",
  "syntax.comment",
  "syntax.function",
  "syntax.type",
  "syntax.variable",
  "syntax.punctuation",
  "spinner",
  "border.default",
] as const;

export type TokenName = (typeof TOKEN_NAMES)[number];

const TOKEN_NAME_SET: ReadonlySet<string> = new Set(TOKEN_NAMES);

export function isTokenName(name: string): name is TokenName {
  return TOKEN_NAME_SET.has(name);
}

export interface TokenStyle {
  fg?: string | undefined;
  bg?: string | undefined;
  bold?: boolean | undefined;
  italic?: boolean | undefined;
  underline?: boolean | undefined;
  dim?: boolean | undefined;
  inverse?: boolean | undefined;
  strikethrough?: boolean | undefined;
}

export interface Theme {
  name: string;
  displayName: string;
  version: 1;
  appearance: "dark" | "light" | "auto";
  palette: Record<string, string>;
  tokens: Partial<Record<TokenName, TokenStyle>>;
  extends?: string | null | undefined;
  ansi16?: Partial<Record<TokenName, TokenStyle>> | undefined;
  /**
   * Overrides used at exactly 256 colors, for tokens whose near-gray tints would
   * collapse into one gray step (the diff row backgrounds).
   */
  ansi256?: Partial<Record<TokenName, TokenStyle>> | undefined;
  /** Where the palette comes from (built-in themes ported from a published color scheme). */
  credit?: ThemeCredit | undefined;
}

export interface ThemeCredit {
  /** The color scheme and its project, e.g. "Catppuccin Mocha". */
  scheme: string;
  /** The repository or spec the hex values were taken from. */
  url: string;
  /** SPDX-style license of that project. */
  license: string;
}
