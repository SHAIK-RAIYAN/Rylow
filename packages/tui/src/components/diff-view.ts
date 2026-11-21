import type { Line } from "../renderer/interface.js";
import type { Component, RenderCtx } from "./types.js";
import { stringWidth, truncateMiddle } from "./utils.js";

export interface DiffViewProps {
  diff: string;
  filename?: string | undefined;
  additions?: number | undefined;
  deletions?: number | undefined;
  compact?: boolean | undefined;
}

export const diffViewComponent: Component<DiffViewProps> = {
  id: "diff-view",
  render(props: DiffViewProps, ctx: RenderCtx): Line[] {
    const adds = props.additions ?? 0;
    const dels = props.deletions ?? 0;
    const name = props.filename || "changes";
    const width = Math.max(ctx.width, 20);

    // Below 40 cols: compact summary only
    if (width < 40 || props.compact) {
      return [
        [
          { text: "  [diff] " },
          { text: truncateMiddle(name, 18), style: "accent" },
          { text: ` +${adds} `, style: "diff.add" },
          { text: `-${dels}`, style: "diff.del" },
        ],
      ];
    }

    const boxWidth = Math.min(width, 100);
    const headerPrefix = `╭─ diff ${name} `;
    const statStr = `+${adds} -${dels} `;
    const remDashes = Math.max(0, boxWidth - stringWidth(headerPrefix) - stringWidth(statStr) - 3);

    const result: Line[] = [
      [
        { text: "  ╭─ diff ", style: "border" },
        { text: name, style: "accent" },
        { text: " ", style: "border" },
        { text: `+${adds}`, style: "diff.add" },
        { text: " ", style: "border" },
        { text: `-${dels}`, style: "diff.del" },
        { text: " ", style: "border" },
        { text: "─".repeat(remDashes), style: "border" },
        { text: "─╮", style: "border" },
      ],
    ];

    const lines = props.diff.split("\n");
    for (const rawLine of lines) {
      const line = rawLine.replace(/\r$/, "");
      if (!line) continue;

      if (line.startsWith("@@")) {
        result.push([
          { text: "  │ ", style: "border" },
          { text: line, style: "diff.hunk" },
        ]);
      } else if (line.startsWith("+")) {
        result.push([
          { text: "  │ ", style: "border" },
          { text: line, style: "diff.add" },
        ]);
      } else if (line.startsWith("-")) {
        result.push([
          { text: "  │ ", style: "border" },
          { text: line, style: "diff.del" },
        ]);
      } else {
        result.push([
          { text: "  │ ", style: "border" },
          { text: line, style: "diff.context" },
        ]);
      }
    }

    result.push([
      { text: "  ╰", style: "border" },
      { text: "─".repeat(Math.max(0, boxWidth - 4)), style: "border" },
      { text: "╯", style: "border" },
    ]);

    return result;
  },
};
