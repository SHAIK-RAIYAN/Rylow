export type TokenName =
  // Base
  | "text"
  | "text.muted"
  | "text.subtle"
  | "text.inverse"
  | "bg"
  | "bg.panel"
  | "bg.elevated"
  | "bg.selection"
  | "border"
  | "border.focus"
  | "accent"
  | "accent.secondary"
  | "link"
  // Status
  | "success"
  | "warning"
  | "error"
  | "info"
  // Roles
  | "role.user"
  | "role.assistant"
  | "role.reasoning"
  | "role.system"
  | "role.subagent"
  // Prompt/composer
  | "prompt.symbol"
  | "prompt.text"
  | "prompt.placeholder"
  | "prompt.cursor"
  | "prompt.chip"
  // Tools
  | "tool.queued"
  | "tool.running"
  | "tool.approval"
  | "tool.success"
  | "tool.error"
  | "tool.cancelled"
  | "tool.name"
  | "tool.args"
  // Risk
  | "risk.r0"
  | "risk.r1"
  | "risk.r2"
  | "risk.r3"
  // Diff
  | "diff.add"
  | "diff.add.bg"
  | "diff.add.word"
  | "diff.del"
  | "diff.del.bg"
  | "diff.del.word"
  | "diff.hunk"
  | "diff.lineNumber"
  | "diff.context"
  // Markdown
  | "md.heading1"
  | "md.heading2"
  | "md.heading3"
  | "md.bold"
  | "md.italic"
  | "md.code"
  | "md.codeBlock.bg"
  | "md.quote"
  | "md.listMarker"
  | "md.hr"
  | "md.tableBorder"
  // Statusline
  | "status.bg"
  | "status.text"
  | "status.segment.model"
  | "status.segment.mode"
  | "status.segment.ctx.ok"
  | "status.segment.ctx.warn"
  | "status.segment.ctx.crit"
  | "status.segment.cost"
  | "status.segment.git"
  // Gauges
  | "gauge.fill"
  | "gauge.empty";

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
}
