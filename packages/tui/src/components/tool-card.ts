import type { Line } from "../renderer/interface.js";
import { diffViewComponent } from "./diff-view.js";
import type { Component, RenderCtx } from "./types.js";
import { truncateMiddle } from "./utils.js";

export type ToolCardState =
  | "queued"
  | "running"
  | "awaiting-approval"
  | "succeeded"
  | "failed"
  | "cancelled";

export interface ToolCardProps {
  name: string;
  state: ToolCardState;
  actionDescription?: string | undefined;
  args?: string | Record<string, unknown> | undefined;
  durationMs?: number | undefined;
  risk?: "R0" | "R1" | "R2" | "R3" | undefined;
  summary?: string | undefined;
  error?: string | undefined;
  outputPreview?: string[] | undefined;
  diff?: string | undefined;
}

const STATE_GLYPHS: Record<ToolCardState, { unicode: string; ascii: string; token: string }> = {
  queued: { unicode: "○", ascii: "[ ]", token: "tool.queued" },
  running: { unicode: "◐", ascii: "[~]", token: "tool.running" },
  "awaiting-approval": { unicode: "◆", ascii: "[?]", token: "tool.approval" },
  succeeded: { unicode: "✓", ascii: "[ok]", token: "tool.success" },
  failed: { unicode: "✗", ascii: "[x]", token: "tool.error" },
  cancelled: { unicode: "⊘", ascii: "[-]", token: "tool.cancelled" },
};

export const toolCardComponent: Component<ToolCardProps> = {
  id: "tool-card",
  render(props: ToolCardProps, ctx: RenderCtx): Line[] {
    const isAscii = ctx.caps.unicode === "ascii";
    const meta = STATE_GLYPHS[props.state] ?? STATE_GLYPHS.queued;
    const glyph = isAscii ? meta.ascii : meta.unicode;
    const result: Line[] = [];

    // Format args summary
    let argsSummary = "";
    if (typeof props.args === "string") {
      argsSummary = props.args;
    } else if (props.args && typeof props.args === "object") {
      argsSummary = Object.entries(props.args)
        .map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : v}`)
        .join(" ");
    }

    if (ctx.width < 60) {
      argsSummary = truncateMiddle(argsSummary, 25);
    }

    // 1. Header line
    const headerLine: Line = [{ text: `  ${glyph} `, style: meta.token }];

    if (props.actionDescription) {
      headerLine.push({ text: props.actionDescription, style: "tool.name" });
    } else {
      headerLine.push({ text: props.name, style: "tool.name" });
      if (argsSummary) {
        headerLine.push({ text: `  ${argsSummary}`, style: "tool.args" });
      }
    }

    if (props.state === "queued") {
      headerLine.push({ text: " (queued)", style: "tool.queued" });
    } else if (props.state === "running") {
      const elapsed = props.durationMs ? `${(props.durationMs / 1000).toFixed(1)}s` : "";
      if (elapsed) headerLine.push({ text: ` (${elapsed})`, style: "text.muted" });
    } else if (props.state === "awaiting-approval") {
      const riskToken = props.risk ? `risk.${props.risk.toLowerCase()}` : "warning";
      headerLine.push(
        { text: ` [${props.risk || "R1"}]`, style: riskToken },
        { text: " awaiting approval", style: "tool.approval" },
      );
    } else if (props.state === "succeeded") {
      if (props.summary) headerLine.push({ text: `  ${props.summary}`, style: "text.muted" });
      if (props.durationMs !== undefined) {
        headerLine.push({
          text: `  ${(props.durationMs / 1000).toFixed(2)}s`,
          style: "text.muted",
        });
      }
    } else if (props.state === "failed") {
      if (props.error) headerLine.push({ text: `  ${props.error}`, style: "tool.error" });
      if (props.durationMs !== undefined) {
        headerLine.push({
          text: `  ${(props.durationMs / 1000).toFixed(2)}s`,
          style: "text.muted",
        });
      }
    } else if (props.state === "cancelled") {
      headerLine.push({ text: " (cancelled)", style: "tool.cancelled" });
    }

    result.push(headerLine);

    // 2. Output previews or diffs
    if (props.diff) {
      const diffLines = diffViewComponent.render({ diff: props.diff }, ctx);
      for (const dl of diffLines) {
        result.push(dl);
      }
    } else if (props.outputPreview && props.outputPreview.length > 0) {
      for (const line of props.outputPreview.slice(-3)) {
        result.push([
          { text: "    │ ", style: "border" },
          { text: truncateMiddle(line, ctx.width - 10), style: "text.muted" },
        ]);
      }
    }

    // 3. Approval action prompt if awaiting approval
    if (props.state === "awaiting-approval") {
      result.push([
        { text: "    " },
        { text: "[y]", style: "accent" },
        { text: " approve  " },
        { text: "[a]", style: "accent" },
        { text: " session  " },
        { text: "[n]", style: "error" },
        { text: " reject  " },
        { text: "[e]", style: "info" },
        { text: " edit" },
      ]);
    }

    return result;
  },
};
