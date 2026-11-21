import type { InputEvent, Line } from "../renderer/interface.js";
import { diffViewComponent } from "./diff-view.js";
import type { Component, RenderCtx } from "./types.js";
import { stringWidth, truncateMiddle } from "./utils.js";

export type ApprovalDecisionChoice = "once" | "session" | "always" | "deny" | "edit";

export interface ApprovalCardProps {
  tool: string;
  args?: Record<string, unknown> | string | undefined;
  risk: "R0" | "R1" | "R2" | "R3";
  explanation?: string | undefined;
  diff?: string | undefined;
  cwd?: string | undefined;
  sandbox?: string | undefined;
  network?: string | undefined;
}

const RISK_LABELS: Record<string, string> = {
  R0: "R0 read",
  R1: "R1 write-reversible",
  R2: "R2 execute",
  R3: "R3 dangerous",
};

export const approvalCardComponent: Component<ApprovalCardProps> = {
  id: "approval-card",
  render(props: ApprovalCardProps, ctx: RenderCtx): Line[] {
    const width = Math.max(ctx.width, 40);
    const boxWidth = Math.min(width, 100);
    const riskLabel = RISK_LABELS[props.risk] || props.risk;
    const isR3 = props.risk === "R3";
    const riskToken = `risk.${props.risk.toLowerCase()}`;

    // Header line
    const headerPrefix = `╭─ Approval needed · ${riskLabel} · ${props.tool} `;
    const remDashes = Math.max(0, boxWidth - stringWidth(headerPrefix) - 2);

    const result: Line[] = [
      [
        { text: "╭─ Approval needed · ", style: "border" },
        { text: riskLabel, style: riskToken },
        { text: " · ", style: "border" },
        { text: props.tool, style: "tool.name" },
        { text: " ", style: "border" },
        { text: "─".repeat(remDashes), style: "border" },
        { text: "╮", style: "border" },
      ],
    ];

    // Command / target line
    let commandStr = "";
    if (typeof props.args === "string") {
      commandStr = props.args;
    } else if (props.args && typeof props.args === "object") {
      const cmd = props.args.command;
      if (typeof cmd === "string") {
        commandStr = `$ ${cmd}`;
      } else {
        commandStr = Object.entries(props.args)
          .map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : v}`)
          .join(" ");
      }
    }

    if (commandStr) {
      result.push([
        { text: "│ ", style: "border" },
        { text: truncateMiddle(commandStr, boxWidth - 6), style: "accent" },
      ]);
    }

    // Explanation line
    if (props.explanation) {
      result.push([
        { text: "│ why: ", style: "border" },
        { text: truncateMiddle(props.explanation, boxWidth - 10), style: "text.muted" },
      ]);
    }

    // Context details (cwd, sandbox, network)
    const cwd = props.cwd ? `cwd: ${truncateMiddle(props.cwd, 20)}` : "";
    const sandbox = `sandbox: ${props.sandbox || "none"}`;
    const network = `network: ${props.network || "on"}`;
    const contextDetails = [cwd, sandbox, network].filter(Boolean).join("   ");

    result.push([
      { text: "│ ", style: "border" },
      { text: contextDetails, style: "text.subtle" },
    ]);

    // Optional Diff preview
    if (props.diff) {
      const diffLines = diffViewComponent.render({ diff: props.diff }, ctx);
      for (const dl of diffLines) {
        result.push([{ text: "│ ", style: "border" }, ...dl]);
      }
    }

    // Action choices line
    const actionLine: Line = [{ text: "│ ", style: "border" }];

    actionLine.push(
      { text: "[y] ", style: "accent" },
      { text: "once   " },
      { text: "[s] ", style: "accent" },
      { text: "this session   " },
    );

    // [a] always is strictly disabled for R3 dangerous operations
    if (!isR3) {
      actionLine.push({ text: "[a] ", style: "accent" }, { text: "always (project-local)   " });
    }

    actionLine.push(
      { text: "[n] ", style: "error" },
      { text: "deny   " },
      { text: "[e] ", style: "info" },
      { text: "edit" },
    );

    result.push(actionLine);

    // Footer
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
