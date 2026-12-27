import type { Line } from "../renderer/interface.js";
import type { TokenName } from "../theme/tokens.js";
import type { Component, RenderCtx } from "./types.js";
import {
  boxRow,
  boxWidthFor,
  lineWidth,
  stringWidth,
  truncateLine,
  truncateMiddle,
} from "./utils.js";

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

const ACTIVE: ReadonlySet<SubagentStatus> = new Set(["running", "ready", "pending", "queued"]);

/** Plain words for a status; "ready"/"pending" read as waiting to start. */
const STATUS_WORDS: Record<SubagentStatus, string> = {
  running: "running",
  ready: "starting",
  pending: "waiting",
  queued: "waiting",
  completed: "done",
  succeeded: "done",
  partial: "partly done",
  failed: "failed",
  cancelled: "cancelled",
  timeout: "timed out",
  budget_exceeded: "over budget",
  skipped: "skipped",
};

function isActive(status: SubagentStatus): boolean {
  return ACTIVE.has(status);
}

/** "12s", "1m 05s": whole seconds. */
function seconds(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

/** Cost for a list row: nothing when it is zero, never "$0.00". */
function costText(usd: number): string {
  if (!(usd > 0)) return "";
  return usd < 0.01 ? "<$0.01" : `$${usd.toFixed(2)}`;
}

/** What the agent is doing, in a few words: its task, else its role. Whitespace collapsed. */
function whatOf(agent: SubagentMonitorItem): string {
  const task = (agent.task ?? "").replace(/\s+/g, " ").trim();
  return task || agent.role;
}

/** The right-hand facts of a row: status word, elapsed time, cost. */
function factsOf(agent: SubagentMonitorItem): string {
  return [
    STATUS_WORDS[agent.status] ?? agent.status,
    seconds(agent.elapsedMs),
    costText(agent.costUsedUsd),
  ]
    .filter(Boolean)
    .join(" · ");
}

function countsOf(agents: SubagentMonitorItem[]): string {
  const active = agents.filter((a) => isActive(a.status)).length;
  const done = agents.length - active;
  return done > 0 ? `${active} running, ${done} done` : `${active} running`;
}

function titleOf(agents: SubagentMonitorItem[]): string {
  return `Agents (${countsOf(agents)})`;
}

export const agentsMonitorComponent: Component<AgentsMonitorProps> = {
  id: "agents-monitor",
  render(props: AgentsMonitorProps, ctx: RenderCtx): Line[] {
    const isAscii = ctx.caps.unicode === "ascii";
    const boxWidth = boxWidthFor(Math.max(ctx.width, 20));
    const inner = Math.max(10, boxWidth - 4);
    const h = isAscii ? "-" : "─";
    const v = isAscii ? "|" : "│";
    const [tl, tr, bl, br] = isAscii ? ["+", "+", "+", "+"] : ["╭", "╮", "╰", "╯"];

    const agents = props.agents ?? [];
    const rawTitle = agents.length === 0 ? "Agents" : titleOf(agents);
    const title = truncateLine([{ text: rawTitle, style: "accent" }], Math.max(1, boxWidth - 6));
    const fill = Math.max(0, boxWidth - 6 - lineWidth(title));
    const result: Line[] = [
      [
        { text: `${tl}${h} `, style: "border" },
        ...title,
        { text: ` ${h.repeat(fill)}${h}${tr}`, style: "border" },
      ],
    ];

    if (agents.length === 0) {
      result.push(boxRow([{ text: "No subagents yet.", style: "text.muted" }], inner, v));
    }

    agents.forEach((agent, i) => {
      const meta = STATUS_GLYPHS[agent.status] ?? STATUS_GLYPHS.pending;
      const glyph = isAscii ? meta.ascii : meta.unicode;
      const num = `${i + 1}. `;
      const facts = factsOf(agent);
      // The facts keep their place on the right; the task gives way to them.
      const room = Math.max(
        4,
        inner - stringWidth(num) - stringWidth(glyph) - 1 - stringWidth(facts) - 2,
      );
      const what = truncateMiddle(whatOf(agent), room);
      const used =
        stringWidth(num) + stringWidth(glyph) + 1 + stringWidth(what) + stringWidth(facts);
      const gap = Math.max(2, inner - used);
      result.push(
        boxRow(
          [
            { text: num, style: "text.subtle" },
            { text: `${glyph} `, style: meta.token },
            { text: what, style: "text" },
            { text: " ".repeat(gap) },
            { text: facts, style: "text.subtle" },
          ],
          inner,
          v,
        ),
      );
      if (agent.error) {
        result.push(
          boxRow(
            [
              { text: `   ${isAscii ? "L" : "⎿"} `, style: "text.subtle" },
              { text: oneLineOf(agent.error), style: "tool.error" },
            ],
            inner,
            v,
          ),
        );
      }
    });

    result.push([{ text: `${bl}${h.repeat(Math.max(0, boxWidth - 2))}${br}`, style: "border" }]);
    return result;
  },
};

function oneLineOf(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Formats a plain-text monitor view for terminal output or slash command
 * responses: one line per agent (number, status glyph, what it does, how long,
 * what it cost). Running agents also show their id so they can be cancelled.
 */
export function formatAgentsMonitorText(props: AgentsMonitorProps): string {
  const agents = props.agents ?? [];
  if (agents.length === 0) {
    return "Subagents Monitor:\n  No active or completed subagents in this session.";
  }
  const lines = [`Subagents Monitor (${countsOf(agents)}):`];
  agents.forEach((agent, i) => {
    const meta = STATUS_GLYPHS[agent.status] ?? STATUS_GLYPHS.pending;
    const tool =
      agent.currentTool && (agent.status === "running" || agent.status === "ready")
        ? ` · ${agent.currentTool}`
        : "";
    const id = isActive(agent.status) ? `  (${agent.id})` : "";
    lines.push(
      `  ${i + 1}. ${meta.ascii} ${truncateMiddle(whatOf(agent), 60)}  ${factsOf(agent)}${tool}${id}`,
    );
    if (agent.error) lines.push(`       ${oneLineOf(agent.error)}`);
  });
  if (agents.some((a) => isActive(a.status))) {
    lines.push("", "Stop one with /agents cancel <id>.");
  }
  return lines.join("\n");
}
