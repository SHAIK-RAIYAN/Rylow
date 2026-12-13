import type { InputEvent, Line, StyledSpan } from "../renderer/interface.js";
import { diffRowCount, diffViewComponent } from "./diff-view.js";
import { approvalKeyHints } from "./tool-card.js";
import type { Component, RenderCtx } from "./types.js";
import { boxRow, boxWidthFor, stringWidth, truncateMiddle } from "./utils.js";

export type ApprovalDecisionChoice = "once" | "session" | "always" | "deny" | "edit";

/** Rows of an edit's diff shown at once in the approval card. */
export const APPROVAL_DIFF_ROWS = 20;

export interface ApprovalCardProps {
  tool: string;
  args?: Record<string, unknown> | string | undefined;
  risk: "R0" | "R1" | "R2" | "R3";
  explanation?: string | undefined;
  /** Preview of the change for edit tools (unified diff). */
  diff?: string | undefined;
  /** First visible diff row (the app scrolls it with the arrow keys). */
  diffOffset?: number | undefined;
  cwd?: string | undefined;
  sandbox?: string | undefined;
  network?: string | undefined;
}

/** What the card asks, e.g. "Approve shell command?" or "Approve edit to src/a.ts?". */
function questionFor(props: ApprovalCardProps): string {
  const a = typeof props.args === "object" && props.args ? props.args : {};
  const path = typeof a.path === "string" ? a.path : undefined;
  switch (props.tool) {
    case "shell":
      return "Approve shell command?";
    case "run_check":
      return "Approve check run?";
    case "edit_file":
      return path ? `Approve edit to ${path}?` : "Approve file edit?";
    case "write_file":
      return path ? `Approve write to ${path}?` : "Approve file write?";
    case "apply_patch":
      return "Approve patch?";
    case "delete_path":
      return path ? `Approve delete of ${path}?` : "Approve delete?";
    default:
      return `Approve ${props.tool}?`;
  }
}

/** The line(s) naming what will run or change. */
function subjectFor(props: ApprovalCardProps): { text: string; style: string } | undefined {
  if (typeof props.args === "string") return { text: props.args, style: "text" };
  const a = props.args;
  if (!a) return undefined;
  if (typeof a.command === "string") return { text: a.command, style: "text" };
  if (props.diff) return undefined;
  const path = typeof a.path === "string" ? a.path : undefined;
  if (path) return { text: path, style: "text" };
  const text = Object.entries(a)
    .map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : v}`)
    .join(" ");
  return text ? { text, style: "text" } : undefined;
}

export const approvalCardComponent: Component<ApprovalCardProps> = {
  id: "approval-card",
  render(props: ApprovalCardProps, ctx: RenderCtx): Line[] {
    const boxWidth = boxWidthFor(Math.max(ctx.width, 40));
    const inner = Math.max(10, boxWidth - 4);
    const riskToken = `risk.${props.risk.toLowerCase()}`;

    // ╭─ Approve shell command? ─────────── R2 ─╮ spans exactly boxWidth columns.
    const question = truncateMiddle(questionFor(props), Math.max(8, boxWidth - 12));
    const fill = Math.max(1, boxWidth - 8 - stringWidth(question) - stringWidth(props.risk));
    const result: Line[] = [
      [
        { text: "╭─ ", style: "border" },
        { text: question, style: "tool.name" },
        { text: ` ${"─".repeat(fill)} `, style: "border" },
        { text: props.risk, style: riskToken },
        { text: " ─╮", style: "border" },
      ],
    ];

    const a = typeof props.args === "object" && props.args ? props.args : {};
    const subject = subjectFor(props);
    if (subject) {
      for (const l of subject.text.split("\n").slice(0, 6)) {
        result.push(boxRow([{ text: truncateMiddle(l, inner), style: subject.style }], inner));
      }
    }
    const why =
      props.explanation ?? (typeof a.description === "string" ? a.description : undefined);
    if (why) {
      result.push(
        boxRow(
          [{ text: truncateMiddle(why.replace(/\s+/g, " "), inner), style: "text.muted" }],
          inner,
        ),
      );
    }
    const facts = [
      props.cwd ? `cwd: ${truncateMiddle(props.cwd, 30)}` : "",
      props.sandbox ? `sandbox: ${props.sandbox}` : "",
      props.network ? `network: ${props.network}` : "",
    ].filter(Boolean);
    if (facts.length > 0) {
      result.push(boxRow([{ text: facts.join("   "), style: "text.subtle" }], inner));
    }

    if (props.diff) {
      const total = diffRowCount(props.diff);
      const offset = Math.min(Math.max(0, props.diffOffset ?? 0), Math.max(0, total - 1));
      const rows = diffViewComponent.render(
        { diff: props.diff, maxLines: APPROVAL_DIFF_ROWS, offset, width: inner },
        ctx,
      );
      for (const row of rows) result.push(boxRow(row, inner));
      if (total > APPROVAL_DIFF_ROWS) {
        const last = Math.min(total, offset + APPROVAL_DIFF_ROWS);
        result.push(
          boxRow(
            [{ text: `rows ${offset + 1}-${last} of ${total}  ↑/↓ scroll`, style: "text.subtle" }],
            inner,
          ),
        );
      }
    }

    result.push(boxRow([], inner));
    const keys: StyledSpan[] = [
      ...approvalKeyHints(props.risk),
      { text: "   esc=no", style: "text.subtle" },
    ];
    result.push(boxRow(keys, inner));
    result.push([
      { text: "╰", style: "border" },
      { text: "─".repeat(Math.max(0, boxWidth - 2)), style: "border" },
      { text: "╯", style: "border" },
    ]);
    return result;
  },

  handleInput(ev: InputEvent, props: ApprovalCardProps): ApprovalDecisionChoice | null {
    if (ev.type !== "key" || ev.kind === "release") return null;

    if (ev.text === "y" || ev.text === "Y") return "once";
    if (ev.text === "s" || ev.text === "S") return "session";
    if (ev.text === "n" || ev.text === "N") return "deny";
    if (ev.text === "e" || ev.text === "E") return "edit";

    if (ev.text === "a" || ev.text === "A") {
      // Never allow 'always' for R3
      if (props.risk !== "R3") {
        return "always";
      }
    }

    return null;
  },
};
