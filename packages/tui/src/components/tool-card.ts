import type { Line, StyledSpan } from "../renderer/interface.js";
import { diffViewComponent } from "./diff-view.js";
import { formatElapsed, spinnerGlyph } from "./spinner.js";
import type { Component, RenderCtx } from "./types.js";
import { lineWidth, stringWidth, truncateLine, truncateMiddle } from "./utils.js";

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
  /** The call's arguments; the card shows the primary one (see `primaryArgOf`). */
  args?: string | Record<string, unknown> | undefined;
  /** Elapsed time: live while running (now - start), final once done. */
  elapsedMs?: number | undefined;
  risk?: "R0" | "R1" | "R2" | "R3" | undefined;
  /** One short result summary, e.g. "84 lines" or "+3 −1". */
  summary?: string | undefined;
  /** Show the summary in the error color (a shell exit code other than 0). */
  summaryIsError?: boolean | undefined;
  error?: string | undefined;
  /** Last lines of live output, shown while running. */
  outputPreview?: string[] | undefined;
  diff?: string | undefined;
  /** Print the approval key hints under the card (the approval card normally owns them). */
  showApprovalKeys?: boolean | undefined;
}

const GLYPHS: Record<
  Exclude<ToolCardState, "running">,
  { unicode: string; ascii: string; token: string }
> = {
  queued: { unicode: "○", ascii: "o", token: "tool.queued" },
  "awaiting-approval": { unicode: "?", ascii: "?", token: "tool.approval" },
  succeeded: { unicode: "✓", ascii: "ok", token: "tool.success" },
  failed: { unicode: "✗", ascii: "x", token: "tool.error" },
  cancelled: { unicode: "⊘", ascii: "-", token: "tool.cancelled" },
};

/** Collapses whitespace so a multi-line command stays on one row. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

/**
 * The one argument worth showing for a call, per tool: a path for file tools,
 * the quoted pattern for grep, the description (or the command) for shell, the
 * host for web_fetch.
 */
export function primaryArgOf(name: string, args: Record<string, unknown> | undefined): string {
  const a = args ?? {};
  const str = (k: string): string | undefined => {
    const v = a[k];
    return typeof v === "string" && v.trim() ? v : undefined;
  };
  switch (name) {
    case "read_file":
    case "edit_file":
    case "write_file":
    case "delete_path":
    case "list_dir":
      return str("path") ?? "";
    case "grep":
    case "glob": {
      const p = str("pattern");
      return p ? `"${oneLine(p)}"` : "";
    }
    case "shell": {
      const d = str("description");
      return oneLine(d ?? str("command") ?? "");
    }
    case "run_check":
      return str("kind") ?? "";
    case "web_fetch": {
      const u = str("url");
      return u ? hostOf(u) : "";
    }
    case "web_search": {
      const q = str("query");
      return q ? `"${oneLine(q)}"` : "";
    }
    case "move_path":
      return `${str("from") ?? ""} → ${str("to") ?? ""}`.trim();
    case "read_many": {
      const paths = Array.isArray(a.paths) ? a.paths.filter((p) => typeof p === "string") : [];
      return paths.length <= 2 ? paths.join(", ") : `${paths.length} files`;
    }
    case "apply_patch":
      return "";
    default: {
      const first =
        str("path") ??
        str("command") ??
        str("query") ??
        str("pattern") ??
        str("url") ??
        str("name");
      if (first) return oneLine(first);
      for (const v of Object.values(a)) {
        if (typeof v === "string" && v.trim()) return oneLine(v);
        if (typeof v === "number" || typeof v === "boolean") return String(v);
      }
      return "";
    }
  }
}

function argText(props: ToolCardProps): string {
  if (typeof props.args === "string") return oneLine(props.args);
  return primaryArgOf(props.name, props.args);
}

/** Labels for the approval choices, shared with the approval card. */
export function approvalKeyHints(risk: string | undefined): StyledSpan[] {
  const parts: StyledSpan[] = [
    { text: "[y]", style: "accent" },
    { text: " yes  " },
    { text: "[s]", style: "accent" },
    { text: " yes for session  " },
  ];
  // "Always" is never offered for dangerous (R3) actions.
  if (risk !== "R3") parts.push({ text: "[a]", style: "accent" }, { text: " always  " });
  parts.push({ text: "[n]", style: "error" }, { text: " no" });
  return parts;
}

export const toolCardComponent: Component<ToolCardProps> = {
  id: "tool-card",
  render(props: ToolCardProps, ctx: RenderCtx): Line[] {
    const isAscii = ctx.caps.unicode === "ascii";
    const total = Math.max(ctx.width, 20) - 1;
    const result: Line[] = [];

    let glyph: string;
    let glyphToken: string;
    if (props.state === "running") {
      glyph = spinnerGlyph(ctx);
      glyphToken = "tool.running";
    } else {
      const meta = GLYPHS[props.state] ?? GLYPHS.queued;
      glyph = isAscii ? meta.ascii : meta.unicode;
      glyphToken = meta.token;
    }

    // Right side: elapsed time. Left side: glyph, name, primary arg, summary.
    const time =
      props.elapsedMs !== undefined &&
      props.state !== "queued" &&
      props.state !== "awaiting-approval"
        ? formatElapsed(props.elapsedMs)
        : "";
    const timeCols = time ? stringWidth(time) + 1 : 0;

    const left: Line = [
      { text: `  ${glyph} `, style: glyphToken },
      { text: props.name, style: "tool.name" },
    ];
    const tail: Line = [];
    if (props.state === "awaiting-approval") {
      tail.push(
        { text: "  · ", style: "text.subtle" },
        { text: "awaiting approval", style: "tool.approval" },
      );
      if (props.risk)
        tail.push({ text: ` ${props.risk}`, style: `risk.${props.risk.toLowerCase()}` });
    } else if (props.state === "cancelled") {
      tail.push(
        { text: "  · ", style: "text.subtle" },
        { text: "cancelled", style: "tool.cancelled" },
      );
    } else if (props.state === "failed" && props.error) {
      const first = truncateMiddle(
        oneLine(props.error.split("\n")[0] ?? ""),
        Math.max(12, Math.floor(total * 0.4)),
      );
      tail.push({ text: "  · ", style: "text.subtle" }, { text: first, style: "tool.error" });
    } else if (props.summary) {
      tail.push(
        { text: "  · ", style: "text.subtle" },
        { text: props.summary, style: props.summaryIsError ? "tool.error" : "text.muted" },
      );
    }

    // The primary arg gets whatever width is left, cut in the middle.
    const arg = argText(props);
    const fixed = lineWidth(left) + lineWidth(tail) + timeCols + (arg ? 2 : 0);
    const argRoom = Math.max(0, total - fixed);
    const argShown = arg && argRoom >= 4 ? truncateMiddle(arg, argRoom) : "";
    const header: Line = [...left];
    if (argShown) header.push({ text: `  ${argShown}`, style: "tool.args" });
    header.push(...tail);
    if (time) {
      const gap = Math.max(1, total - lineWidth(header) - stringWidth(time));
      header.push({ text: " ".repeat(gap) }, { text: time, style: "text.subtle" });
    }
    result.push(truncateLine(header, total));

    // Body: a diff preview, live output, or the first lines of an error.
    const bar: StyledSpan[] = [{ text: "   │ ", style: "border.default" }];
    if (props.diff) {
      result.push(
        ...diffViewComponent.render({ diff: props.diff, maxLines: 12, indent: bar }, ctx),
      );
    } else if (props.state === "failed" && props.error) {
      const lines = props.error
        .split("\n")
        .map((l) => l.trimEnd())
        .filter((l) => l.trim())
        .slice(0, 3);
      // The first line is already in the header when it fits; show the rest.
      for (const l of lines.slice(1)) {
        result.push(
          truncateLine(
            [...bar, { text: truncateMiddle(l, Math.max(4, total - 6)), style: "tool.error" }],
            total,
          ),
        );
      }
    } else if (props.state === "running" && props.outputPreview && props.outputPreview.length > 0) {
      for (const l of props.outputPreview.slice(-3)) {
        result.push(
          truncateLine(
            [...bar, { text: truncateMiddle(l, Math.max(4, total - 6)), style: "text.muted" }],
            total,
          ),
        );
      }
    }

    if (props.state === "awaiting-approval" && props.showApprovalKeys) {
      result.push(truncateLine([{ text: "    " }, ...approvalKeyHints(props.risk)], total));
    }

    return result;
  },
};
