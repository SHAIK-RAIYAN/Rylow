import type { Line, StyledSpan } from "../renderer/interface.js";
import type { TokenName } from "../theme/tokens.js";
import type { Component, RenderCtx } from "./types.js";
import { boxWidthFor, stringWidth, truncateMiddle } from "./utils.js";

export type SubagentStatus =
  | "pending"
  | "queued"
  | "ready"
  | "running"
  | "completed"
  | "succeeded"
  | "partial"
  | "failed"
  | "cancelled"
  | "timeout"
  | "budget_exceeded"
  | "skipped";

export interface SubagentMonitorItem {
  id: string;
  specId?: string | undefined;
  role: string;
  model: string;
  status: SubagentStatus;
  turns: number;
  tokensUsed: number;
  costUsedUsd: number;
  budget?:
    | {
        maxTokens?: number | undefined;
        maxCostUsd?: number | undefined;
      }
    | undefined;
  elapsedMs: number;
  currentTool?: string | undefined;
  task?: string | undefined;
  filesChanged?: number | undefined;
  error?: string | undefined;
}

export interface AgentsMonitorProps {
  agents: SubagentMonitorItem[];
  title?: string | undefined;
}

const STATUS_GLYPHS: Record<SubagentStatus, { unicode: string; ascii: string; token: TokenName }> =
  {
    running: { unicode: "◐", ascii: "[~]", token: "tool.running" },
    ready: { unicode: "◐", ascii: "[~]", token: "tool.running" },
    pending: { unicode: "○", ascii: "[ ]", token: "tool.queued" },
    queued: { unicode: "○", ascii: "[ ]", token: "tool.queued" },
    completed: { unicode: "✓", ascii: "[v]", token: "tool.success" },
    succeeded: { unicode: "✓", ascii: "[v]", token: "tool.success" },
    partial: { unicode: "▲", ascii: "[!]", token: "warning" },
    failed: { unicode: "✗", ascii: "[x]", token: "tool.error" },
    cancelled: { unicode: "⊘", ascii: "[-]", token: "tool.cancelled" },
    timeout: { unicode: "⏱", ascii: "[T]", token: "warning" },
    budget_exceeded: { unicode: "$", ascii: "[$]", token: "status.segment.cost" },
    skipped: { unicode: "⤼", ascii: "[s]", token: "text.muted" },
  };

export const agentsMonitorComponent: Component<AgentsMonitorProps> = {
  id: "agents-monitor",
  render(props: AgentsMonitorProps, ctx: RenderCtx): Line[] {
    const isAscii = ctx.caps.unicode === "ascii";
    const width = Math.max(ctx.width, 40);
    const boxWidth = boxWidthFor(width);

    const cornerTL = isAscii ? "+- " : "╭─ ";
    const cornerTR = isAscii ? " -+" : " ─╮";
    const cornerBL = isAscii ? "+-" : "╰─";
    const cornerBR = isAscii ? "-+" : "─╯";
    const pipe = isAscii ? "| " : "│ ";
    const dash = isAscii ? "-" : "─";

    if (!props.agents || props.agents.length === 0) {
      const title = "Subagents Monitor";
      const remDashes = Math.max(
        0,
        boxWidth - stringWidth(cornerTL) - stringWidth(title) - stringWidth(cornerTR),
      );
      const bottomDashes = Math.max(0, boxWidth - stringWidth(cornerBL) - stringWidth(cornerBR));

      return [
        [
          { text: cornerTL, style: "border" },
          { text: title, style: "accent" },
          { text: ` ${dash.repeat(remDashes)}`, style: "border" },
          { text: cornerTR, style: "border" },
        ],
        [
          { text: pipe, style: "border" },
          { text: "No active or completed subagents in this session.", style: "text.muted" },
        ],
        [
          { text: cornerBL, style: "border" },
          { text: dash.repeat(bottomDashes), style: "border" },
          { text: cornerBR, style: "border" },
        ],
      ];
    }

    const activeCount = props.agents.filter(
      (a) =>
        a.status === "running" ||
        a.status === "ready" ||
        a.status === "pending" ||
        a.status === "queued",
    ).length;
    const completedCount = props.agents.length - activeCount;

    const title = `Subagents Monitor (${activeCount} active, ${completedCount} finished)`;
    const remDashes = Math.max(
      0,
      boxWidth - stringWidth(cornerTL) - stringWidth(title) - stringWidth(cornerTR),
    );
    const bottomDashes = Math.max(0, boxWidth - stringWidth(cornerBL) - stringWidth(cornerBR));

    const result: Line[] = [
      [
        { text: cornerTL, style: "border" },
        { text: title, style: "accent" },
        { text: ` ${dash.repeat(remDashes)}`, style: "border" },
        { text: cornerTR, style: "border" },
      ],
    ];

    for (let i = 0; i < props.agents.length; i++) {
      const agent = props.agents[i];
      if (!agent) continue;
      const meta = STATUS_GLYPHS[agent.status] ?? STATUS_GLYPHS.pending;
      const glyph = isAscii ? meta.ascii : meta.unicode;

      // Line 1: Header line for subagent
      const idStr =
        agent.specId && agent.specId !== agent.id
          ? `${agent.specId} (${truncateMiddle(agent.id, 10)})`
          : truncateMiddle(agent.id, 14);
      const roleStr = `[${agent.role}]`;
      const modelStr = truncateMiddle(agent.model, 20);

      const headerLine: Line = [
        { text: pipe, style: "border" },
        { text: `${glyph} `, style: meta.token },
        { text: `${idStr} `, style: "accent" },
        { text: `${roleStr} `, style: "role.subagent" },
        { text: `${modelStr} `, style: "status.segment.model" },
        { text: `· ${agent.status}`, style: meta.token },
      ];
      result.push(headerLine);

      // Line 2: Metrics line
      const tokK =
        agent.tokensUsed >= 1000
          ? `${(agent.tokensUsed / 1000).toFixed(1)}k`
          : `${agent.tokensUsed}`;
      const costStr = `$${agent.costUsedUsd.toFixed(2)}`;
      const budgetCostStr = agent.budget?.maxCostUsd
        ? ` / max $${agent.budget.maxCostUsd.toFixed(2)}`
        : "";
      const timeStr = `${(agent.elapsedMs / 1000).toFixed(1)}s`;

      const metricsSpans: StyledSpan[] = [
        { text: pipe, style: "border" },
        { text: "   ", style: "text.muted" },
        { text: `turns: ${agent.turns}`, style: "text.muted" },
        { text: " · ", style: "border" },
        { text: `${tokK} tok (${costStr}${budgetCostStr})`, style: "status.segment.cost" },
        { text: " · ", style: "border" },
        { text: timeStr, style: "text.muted" },
      ];

      if (agent.currentTool && (agent.status === "running" || agent.status === "ready")) {
        metricsSpans.push({ text: " · ", style: "border" });
        metricsSpans.push({ text: `tool: ${agent.currentTool}`, style: "tool.name" });
      }

      if (agent.filesChanged && agent.filesChanged > 0) {
        metricsSpans.push({ text: " · ", style: "border" });
        metricsSpans.push({ text: `files: ${agent.filesChanged}`, style: "diff.add" });
      }

      result.push(metricsSpans);

      // Line 3: Task or error line if present
      if (agent.error) {
        result.push([
          { text: pipe, style: "border" },
          { text: "   error: ", style: "tool.error" },
          { text: truncateMiddle(agent.error, boxWidth - 14), style: "tool.error" },
        ]);
      } else if (agent.task) {
        result.push([
          { text: pipe, style: "border" },
          { text: "   task: ", style: "text.muted" },
          { text: truncateMiddle(agent.task, boxWidth - 14), style: "text.subtle" },
        ]);
      }

      // Add a blank separator line between agents if not the last
      if (i < props.agents.length - 1) {
        result.push([{ text: pipe, style: "border" }]);
      }
    }

    // Actions line
    result.push([
      { text: pipe, style: "border" },
      {
        text: "Actions: Enter: transcript · c: cancel <id> · d: diff · a: approve merge",
        style: "text.muted",
      },
    ]);

    // Bottom border
    result.push([
      { text: cornerBL, style: "border" },
      { text: dash.repeat(bottomDashes), style: "border" },
      { text: cornerBR, style: "border" },
    ]);

    return result;
  },
};

/**
 * Formats a plain-text monitor view suitable for terminal output or slash command responses.
 */
export function formatAgentsMonitorText(props: AgentsMonitorProps): string {
  if (!props.agents || props.agents.length === 0) {
    return "Subagents Monitor:\n  No active or completed subagents in this session.";
  }

  const activeCount = props.agents.filter(
    (a) =>
      a.status === "running" ||
      a.status === "ready" ||
      a.status === "pending" ||
      a.status === "queued",
  ).length;
  const finishedCount = props.agents.length - activeCount;

  const lines = [`Subagents Monitor (${activeCount} active, ${finishedCount} finished):\n`];

  for (const agent of props.agents) {
    const meta = STATUS_GLYPHS[agent.status] ?? STATUS_GLYPHS.pending;
    const glyph = meta.ascii;
    const tokK =
      agent.tokensUsed >= 1000 ? `${(agent.tokensUsed / 1000).toFixed(1)}k` : `${agent.tokensUsed}`;
    const costStr = `$${agent.costUsedUsd.toFixed(2)}`;
    const budgetStr = agent.budget?.maxCostUsd
      ? ` / max $${agent.budget.maxCostUsd.toFixed(2)}`
      : "";
    const timeStr = `${(agent.elapsedMs / 1000).toFixed(1)}s`;

    const idStr =
      agent.specId && agent.specId !== agent.id ? `${agent.specId} (${agent.id})` : agent.id;

    lines.push(`  ${glyph} ${idStr} [${agent.role}] ${agent.model}`);

    let statusLine = `      Status:   ${agent.status}`;
    if (agent.currentTool && (agent.status === "running" || agent.status === "ready")) {
      statusLine += ` (tool: ${agent.currentTool})`;
    }
    if (agent.filesChanged && agent.filesChanged > 0) {
      statusLine += ` (files: ${agent.filesChanged})`;
    }
    lines.push(statusLine);

    lines.push(
      `      Metrics:  turns: ${agent.turns}, tokens: ${tokK} (${costStr}${budgetStr}), elapsed: ${timeStr}`,
    );

    if (agent.error) {
      lines.push(`      Error:    ${agent.error}`);
    } else if (agent.task) {
      lines.push(`      Task:     ${agent.task}`);
    }
    lines.push("");
  }

  lines.push(
    "Keybindings / Actions:\n  Enter: view transcript | c: cancel <id> | d: diff | a: approve merge",
  );

  return lines.join("\n");
}
