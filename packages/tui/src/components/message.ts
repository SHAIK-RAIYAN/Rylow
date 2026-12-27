import type { Line } from "../renderer/interface.js";
import { renderMarkdown, wrapPreserved } from "./markdown.js";
import type { Component, RenderCtx } from "./types.js";
import { boxRow, boxWidthFor, stringWidth } from "./utils.js";

export interface UserMessageProps {
  content: string;
}

/** Marker and indent of message text: "> " / "● " on the first row, two spaces after. */
const MESSAGE_INDENT = 2;

/** The user's message: a dim "> " and the text exactly as typed (indentation and spacing kept). */
export const userMessageComponent: Component<UserMessageProps> = {
  id: "user-message",
  render(props: UserMessageProps, ctx: RenderCtx): Line[] {
    const room = Math.max(10, ctx.width - 1 - MESSAGE_INDENT);
    const rows: Line[] = [];
    for (const paragraph of props.content.split(/\r\n|\r|\n/)) {
      // Word-wrapped to the width: a long line never runs past the edge.
      rows.push(...wrapPreserved(paragraph, room));
    }
    if (rows.length === 0) rows.push([]);
    return rows.map((row, i) => [
      i === 0 ? { text: "> ", style: "text.subtle" } : { text: " ".repeat(MESSAGE_INDENT) },
      ...row,
    ]);
  },
};

export interface AssistantMessageProps {
  content: string;
  /** Kept for callers that pass it; a streaming message renders exactly like a finished one. */
  streaming?: boolean | undefined;
  /**
   * This text continues an answer whose first part is already on screen: no
   * "●" bullet, just the indent. A streamed answer is committed paragraph by
   * paragraph; only the first paragraph carries the bullet.
   */
  continuation?: boolean | undefined;
}

/** The assistant's reply: markdown after a "●" bullet, the following rows indented under it. */
export const assistantMessageComponent: Component<AssistantMessageProps> = {
  id: "assistant-message",
  render(props: AssistantMessageProps, ctx: RenderCtx): Line[] {
    const inner: RenderCtx = { ...ctx, width: Math.max(12, ctx.width - MESSAGE_INDENT) };
    const ascii = ctx.caps?.unicode === "ascii";
    const bullet = { text: ascii ? "* " : "● ", style: "role.assistant" };
    const indent = { text: " ".repeat(MESSAGE_INDENT) };
    let first = !props.continuation;
    return renderMarkdown(props.content, inner).map((line) => {
      if (line.length === 0) return line;
      const lead = first ? bullet : indent;
      first = false;
      return [lead, ...line];
    });
  },
};

export interface ReasoningBlockProps {
  reasoning: string;
  expanded?: boolean | undefined;
  /** How long the model thought; the collapsed line reads "Thought for 8s". */
  durationMs?: number | undefined;
}

export const reasoningBlockComponent: Component<ReasoningBlockProps> = {
  id: "reasoning-block",
  render(props: ReasoningBlockProps, ctx: RenderCtx): Line[] {
    if (!props.reasoning) return [];

    if (!props.expanded) {
      const what =
        props.durationMs !== undefined
          ? `Thought for ${formatElapsedShort(props.durationMs)}`
          : `Thought for ${props.reasoning.length} characters (collapsed)`;
      return [[{ text: `  ▸ ${what}`, style: "role.reasoning" }]];
    }

    const boxWidth = boxWidthFor(ctx.width);
    const inner = Math.max(10, boxWidth - 4);
    const took = props.durationMs !== undefined ? ` ${formatElapsedShort(props.durationMs)} ` : " ";
    const title = ` Thinking${took}`;
    const result: Line[] = [
      [
        { text: "╭─", style: "border" },
        { text: title, style: "role.reasoning" },
        { text: "─".repeat(Math.max(0, boxWidth - 3 - stringWidth(title))), style: "border" },
        { text: "╮", style: "border" },
      ],
    ];
    for (const paragraph of props.reasoning.split(/\r\n|\r|\n/)) {
      for (const row of wrapPreserved(paragraph, inner, "role.reasoning")) {
        result.push(boxRow(row, inner));
      }
    }
    result.push([
      { text: "╰", style: "border" },
      { text: "─".repeat(Math.max(0, boxWidth - 2)), style: "border" },
      { text: "╯", style: "border" },
    ]);
    return result;
  },
};

/** "8s", "1m 05s": whole seconds (never "0.0s" for a quick thought). */
function formatElapsedShort(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}
