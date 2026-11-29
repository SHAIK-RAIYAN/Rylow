import type { Line } from "../renderer/interface.js";
import { renderMarkdown } from "./markdown.js";
import type { Component, RenderCtx } from "./types.js";
import { stringWidth } from "./utils.js";

export interface UserMessageProps {
  content: string;
}

export const userMessageComponent: Component<UserMessageProps> = {
  id: "user-message",
  render(props: UserMessageProps, ctx: RenderCtx): Line[] {
    const lines = props.content.split("\n");
    const width = Math.max(ctx.width, 20);

    if (ctx.density === "compact") {
      const result: Line[] = [
        [
          { text: "● ", style: "prompt.symbol" },
          { text: "you: ", style: "role.user" },
        ],
      ];
      for (const l of lines) {
        result.push([{ text: `  ${l}` }]);
      }
      return result;
    }

    const boxWidth = Math.min(width, 100);
    const topBar = "─".repeat(Math.max(0, boxWidth - 8));
    const bottomBar = "─".repeat(Math.max(0, boxWidth - 2));

    const result: Line[] = [
      [
        { text: "┌ you ", style: "border" },
        { text: topBar, style: "border" },
        { text: "┐", style: "border" },
      ],
    ];

    for (const l of lines) {
      const padding = " ".repeat(Math.max(0, boxWidth - 4 - stringWidth(l)));
      result.push([
        { text: "│ ", style: "border" },
        { text: l },
        { text: padding },
        { text: " │", style: "border" },
      ]);
    }

    result.push([
      { text: "└", style: "border" },
      { text: bottomBar, style: "border" },
      { text: "┘", style: "border" },
    ]);

    return result;
  },
};

export interface AssistantMessageProps {
  content: string;
  streaming?: boolean | undefined;
  hideHeader?: boolean | undefined;
}

export const assistantMessageComponent: Component<AssistantMessageProps> = {
  id: "assistant-message",
  render(props: AssistantMessageProps, ctx: RenderCtx): Line[] {
    const result: Line[] = [];
    if (!props.hideHeader) {
      result.push([
        { text: "● ", style: "role.assistant" },
        { text: "rylow", style: "role.assistant" },
        props.streaming ? { text: " [streaming...]", style: "text.muted" } : { text: "" },
      ]);
    }

    const mdLines = renderMarkdown(props.content, ctx);
    for (const line of mdLines) {
      result.push([{ text: "  " }, ...line]);
    }

    return result;
  },
};

export interface ReasoningBlockProps {
  reasoning: string;
  expanded?: boolean | undefined;
}

export const reasoningBlockComponent: Component<ReasoningBlockProps> = {
  id: "reasoning-block",
  render(props: ReasoningBlockProps, ctx: RenderCtx): Line[] {
    if (!props.reasoning) return [];

    if (!props.expanded) {
      return [
        [
          { text: "  💭 ", style: "role.reasoning" },
          {
            text: `Thought for ${props.reasoning.length} characters (collapsed)`,
            style: "text.muted",
          },
        ],
      ];
    }

    const lines = props.reasoning.split("\n");
    const width = Math.min(ctx.width, 100);
    const borderFill = "─".repeat(Math.max(0, width - 16));

    const result: Line[] = [
      [
        { text: "  ╭─ Thinking ", style: "border" },
        { text: borderFill, style: "border" },
        { text: "─╮", style: "border" },
      ],
    ];

    for (const line of lines) {
      result.push([
        { text: "  │ ", style: "border" },
        { text: line, style: "role.reasoning" },
      ]);
    }

    result.push([
      { text: "  ╰", style: "border" },
      { text: "─".repeat(Math.max(0, width - 6)), style: "border" },
      { text: "╯", style: "border" },
    ]);

    return result;
  },
};
