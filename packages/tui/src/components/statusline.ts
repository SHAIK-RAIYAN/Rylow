import type { Line, StyledSpan } from "../renderer/interface.js";
import type { Component, RenderCtx } from "./types.js";
import { lineWidth, truncateLine, truncateMiddle, withBg } from "./utils.js";

export interface StatusLineProps {
  model: string;
  mode: string;
  effort?: string | undefined;
  contextPercent?: number | undefined;
  costUsd?: number | undefined;
  /** Some usage had no catalog price. The known part is shown with a "+"; with nothing known, no cost at all. */
  costUnknown?: boolean | undefined;
  isFree?: boolean | undefined;
  /** What an API said is left of a free or capped key ("$4.50 left"); only set when it returned a number. */
  quota?: string | undefined;
  gitBranch?: string | undefined;
  subagents?: number | undefined;
  /** A turn is running: the working row owns "esc to interrupt", so the left hint stays empty. */
  running?: boolean | undefined;
  /** Replaces the left hint ("? for shortcuts"), e.g. "Enter to queue" or "Press Ctrl+C again to exit". */
  hint?: string | undefined;
  /** The microphone is open (listening) or its words are being finished (transcribing). */
  voice?: "listening" | "transcribing" | undefined;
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

/** Spends below this are noise in a status line (and "$0.00" would read as "free"). */
const MIN_SHOWN_COST_USD = 0.01;

/**
 * The cost segment, or nothing: never "$?", never "$0.0000". A spend under a
 * cent is not worth a column; a partly priced total keeps a "+" ("$0.12+").
 */
export function formatCost(
  props: Pick<StatusLineProps, "costUsd" | "costUnknown" | "isFree">,
): string | undefined {
  if (props.isFree) return "free";
  const known = props.costUsd ?? 0;
  if (!(known >= MIN_SHOWN_COST_USD)) return undefined;
  const text = `$${known.toFixed(2)}`;
  return props.costUnknown ? `${text}+` : text;
}

/** What a row keeps, from everything (step 0) down to the mode alone. */
const DROP_ORDER = [
  "effort",
  "agents",
  "branch",
  "hint",
  "quota",
  "model-long",
  "cost",
  "ctx",
  "model-short",
  "model",
] as const;

export const statusLineComponent: Component<StatusLineProps> = {
  id: "status-line",
  render(props: StatusLineProps, ctx: RenderCtx): Line[] {
    const total = Math.max(ctx.width, 20) - 1;
    const dot = ctx.caps.unicode === "ascii" ? " | " : " · ";
    const sep: StyledSpan = { text: dot, style: "text.subtle" };
    const modeStyle = KNOWN_MODES.has(props.mode)
      ? `status.mode.${props.mode}`
      : "status.segment.mode";
    const name = shortModelName(props.model);
    // A bogus percentage (NaN or Infinity from a zero-sized window) is not shown: never "NaN% ctx".
    const pct =
      props.contextPercent === undefined || !Number.isFinite(props.contextPercent)
        ? undefined
        : Math.round(props.contextPercent);
    const cost = formatCost(props);
    const hintText = props.hint ?? (props.running ? "" : "? for shortcuts");

    // Everything but the mode is optional. When the row is too narrow, segments
    // go in DROP_ORDER (the hint on the left before cost and context, the model
    // is shortened before cost and context go); the mode, the one thing that says what the
    // agent may do on its own, is always shown.
    const build = (step: number): { left: StyledSpan[]; right: StyledSpan[] } => {
      const dropped = new Set<string>(DROP_ORDER.slice(0, step));
      const left: StyledSpan[] = [{ text: " " }];
      if (!dropped.has("hint") && hintText) left.push({ text: hintText, style: "text.subtle" });
      if (!dropped.has("branch") && props.gitBranch && total >= 100) {
        // With no hint on the left the branch stands alone, without a leading dot.
        if (hintText && !dropped.has("hint")) left.push(sep);
        left.push({ text: props.gitBranch, style: "status.segment.git" });
      }
      const right: StyledSpan[] = [];
      const add = (...spans: StyledSpan[]) => {
        if (right.length > 0) right.push(sep);
        right.push(...spans);
      };
      if (props.voice) {
        const dotGlyph = ctx.caps.unicode === "ascii" ? "*" : "●";
        add({
          text: `${dotGlyph} ${props.voice === "listening" ? "mic" : "mic…"}`,
          style: props.voice === "listening" ? "status.segment.ctx.crit" : "text.subtle",
        });
      }
      if (!dropped.has("agents") && props.subagents && props.subagents > 0) {
        const n = props.subagents;
        add({ text: `${n} ${n === 1 ? "agent" : "agents"}`, style: "role.subagent" });
      }
      if (!dropped.has("model")) {
        const max = dropped.has("model-short") ? 6 : dropped.has("model-long") ? 14 : 40;
        // No model yet: say so (a bare "· ask" would read like a rendering bug).
        if (name) add({ text: truncateMiddle(name, max), style: "status.segment.model" });
        else add({ text: "no model", style: "status.segment.ctx.warn" });
        if (!dropped.has("effort") && props.effort) {
          right.push(sep, { text: props.effort, style: "status.text" });
        }
      }
      add({ text: props.mode, style: modeStyle });
      if (!dropped.has("ctx") && pct !== undefined) {
        add({ text: `${pct}% ctx`, style: contextStyle(pct) });
      }
      if (!dropped.has("quota") && props.quota) {
        add({ text: props.quota, style: "text.subtle" });
      }
      if (!dropped.has("cost") && cost) {
        add({
          text: cost,
          style: cost === "free" ? "status.segment.ctx.ok" : "status.segment.cost",
        });
      }
      right.push({ text: " " });
      return { left, right };
    };

    let row: Line = [];
    for (let step = 0; step <= DROP_ORDER.length; step++) {
      const { left, right } = build(step);
      const gap = total - lineWidth(left) - lineWidth(right);
      // The hint and the right side keep two columns between them.
      if (
        gap >= 2 ||
        (gap >= 0 && !left.some((s) => s.style === "text.subtle")) ||
        step === DROP_ORDER.length
      ) {
        row = [...left, { text: " ".repeat(Math.max(0, gap)), style: "status.text" }, ...right];
        break;
      }
    }
    return [withBg(truncateLine(row, total), "status.bg", total)];
  },
};
