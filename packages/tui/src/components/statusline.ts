import type { Line, StyledSpan } from "../renderer/interface.js";
import type { Component, RenderCtx } from "./types.js";
import { truncateMiddle } from "./utils.js";

export interface StatusLineProps {
  model: string;
  mode: string;
  effort?: string | undefined;
  contextPercent?: number | undefined;
  costUsd?: number | undefined;
  isFree?: boolean | undefined;
  gitBranch?: string | undefined;
  subagents?: number | undefined;
}

export const statusLineComponent: Component<StatusLineProps> = {
  id: "status-line",
  render(props: StatusLineProps, ctx: RenderCtx): Line[] {
    const isAscii = ctx.caps.unicode === "ascii";
    const sep = isAscii ? " | " : " │ ";
    const width = Math.max(ctx.width, 20);

    const spans: StyledSpan[] = [];

    // 1. Model segment (always shown)
    const modelStr = width < 40 ? truncateMiddle(props.model, 14) : props.model;
    spans.push({ text: modelStr, style: "status.segment.model" });

    // 2. Mode segment (shown if width >= 60)
    if (width >= 60) {
      spans.push({ text: sep, style: "status.text" });
      spans.push({ text: props.mode, style: "status.segment.mode" });
    }

    // 2b. Effort segment (shown if width >= 70 and configured)
    if (width >= 70 && props.effort) {
      spans.push({ text: sep, style: "status.text" });
      spans.push({ text: `effort: ${props.effort}`, style: "status.text" });
    }

    // 3. Context percentage
    if (props.contextPercent !== undefined) {
      const pct = Math.round(props.contextPercent);
      const ctxStyle =
        pct >= 90
          ? "status.segment.ctx.crit"
          : pct >= 75
            ? "status.segment.ctx.warn"
            : "status.segment.ctx.ok";

      spans.push({ text: sep, style: "status.text" });
      spans.push({ text: `ctx ${pct}%`, style: ctxStyle });
    }

    // 4. Cost segment (shown if width >= 45)
    // Do not display misleading zero values when information is unavailable.
    if (width >= 45) {
      if (props.isFree) {
        spans.push({ text: sep, style: "status.text" });
        spans.push({ text: "free", style: "status.segment.ctx.ok" });
      } else if (props.costUsd !== undefined && props.costUsd > 0) {
        spans.push({ text: sep, style: "status.text" });
        const costStr =
          props.costUsd < 0.01 ? `$${props.costUsd.toFixed(4)}` : `$${props.costUsd.toFixed(2)}`;
        spans.push({
          text: costStr,
          style: "status.segment.cost",
        });
      }
    }

    // 5. Git branch (shown if width >= 80)
    if (width >= 80 && props.gitBranch) {
      spans.push({ text: sep, style: "status.text" });
      spans.push({ text: props.gitBranch, style: "status.segment.git" });
    }

    // 6. Subagents count (shown if width >= 100)
    if (width >= 100 && props.subagents && props.subagents > 0) {
      spans.push({ text: sep, style: "status.text" });
      spans.push({
        text: `${props.subagents} ${props.subagents === 1 ? "agent" : "agents"}`,
        style: "role.subagent",
      });
    }

    return [spans];
  },
};
