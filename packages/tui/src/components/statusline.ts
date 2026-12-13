import type { Line, StyledSpan } from "../renderer/interface.js";
import type { Component, RenderCtx } from "./types.js";
import { lineWidth, truncateLine, truncateMiddle, withBg } from "./utils.js";

export interface StatusLineProps {
  model: string;
  mode: string;
  effort?: string | undefined;
  contextPercent?: number | undefined;
  costUsd?: number | undefined;
  /** Some usage had no catalog price: shown as "$?" (or "$0.12+?"). */
  costUnknown?: boolean | undefined;
  isFree?: boolean | undefined;
  gitBranch?: string | undefined;
  subagents?: number | undefined;
  /** A turn is running: the right-hand hint says "esc interrupt". */
  running?: boolean | undefined;
}

/** "anthropic/claude-sonnet-5-5" -> "claude-sonnet-5-5": the provider prefix is noise in a status line. */
export function shortModelName(model: string): string {
  const slash = model.indexOf("/");
  return slash > 0 && slash < model.length - 1 ? model.slice(slash + 1) : model;
}

const KNOWN_MODES = new Set(["plan", "ask", "auto-edit", "auto", "yolo"]);

/** Context-usage color: ok below 70%, warning from 70%, critical from 90%. */
export function contextStyle(pct: number): string {
  if (pct >= 90) return "status.segment.ctx.crit";
  if (pct >= 70) return "status.segment.ctx.warn";
  return "status.segment.ctx.ok";
}

function formatCost(props: StatusLineProps): string | undefined {
  if (props.isFree) return "free";
  const known = props.costUsd ?? 0;
  if (known > 0 || props.costUnknown) {
    // $0.0042, $0.042, $0.15, $12.30: enough digits to see small spends, no noise on big ones.
    const digits =
      known < 0.01
        ? known.toFixed(4)
        : known < 1
          ? known.toFixed(3).replace(/0$/, "")
          : known.toFixed(2);
    const knownStr = `$${digits}`;
    return props.costUnknown ? (known > 0 ? `${knownStr}+?` : "$?") : knownStr;
  }
  // Never print a misleading $0.00 when nothing was spent or priced yet.
  return undefined;
}

export const statusLineComponent: Component<StatusLineProps> = {
  id: "status-line",
  render(props: StatusLineProps, ctx: RenderCtx): Line[] {
    const total = Math.max(ctx.width, 20) - 1;
    const gap: StyledSpan = { text: "  ", style: "status.text" };
    const dot = ctx.caps.unicode === "ascii" ? " | " : " · ";

    const left: StyledSpan[] = [{ text: " " }];

    // Model (always) and reasoning effort.
    const name = shortModelName(props.model);
    left.push({
      text: total < 40 ? truncateMiddle(name, 14) : name,
      style: "status.segment.model",
    });
    if (props.effort && total >= 50) {
      left.push({ text: `${dot}${props.effort}`, style: "status.text" });
    }

    // Mode chip, colored by how much the agent may do on its own.
    if (total >= 40) {
      left.push(gap, {
        text: props.mode,
        style: KNOWN_MODES.has(props.mode) ? `status.mode.${props.mode}` : "status.segment.mode",
      });
    }

    if (props.contextPercent !== undefined) {
      const pct = Math.round(props.contextPercent);
      left.push(gap, { text: `ctx ${pct}%`, style: contextStyle(pct) });
    }

    const cost = total >= 45 ? formatCost(props) : undefined;
    if (cost) {
      left.push(gap, {
        text: cost,
        style: cost === "free" ? "status.segment.ctx.ok" : "status.segment.cost",
      });
    }

    if (props.subagents && props.subagents > 0 && total >= 60) {
      left.push(gap, { text: `agents ${props.subagents}`, style: "role.subagent" });
    }

    if (props.gitBranch && total >= 100) {
      left.push(gap, { text: props.gitBranch, style: "status.segment.git" });
    }

    // Key hints on the right, only when they fit with a gap to spare.
    const hints = props.running ? `esc interrupt${dot}/ commands` : `/ commands${dot}/help`;
    const row: Line = [...left];
    const room = total - lineWidth(left) - 3;
    if (room >= hints.length) {
      row.push(
        { text: " ".repeat(total - lineWidth(left) - hints.length - 1), style: "status.text" },
        { text: hints, style: "text.subtle" },
      );
    }

    return [withBg(truncateLine(row, total), "status.bg", total)];
  },
};
