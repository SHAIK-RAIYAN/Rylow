import type { InputEvent, Line } from "../renderer/interface.js";
import type { Component, RenderCtx } from "./types.js";

export interface AutocompleteItem {
  command: string;
  description: string;
  args?: string | undefined;
}

export interface AutocompleteState {
  prefix: string;
  items: AutocompleteItem[];
  selectedIndex: number;
}

export const DEFAULT_SLASH_COMMANDS: AutocompleteItem[] = [
  { command: "/help", description: "Show available commands and keybindings" },
  { command: "/model", args: "[id]", description: "Show or switch active LLM model" },
  { command: "/theme", args: "[name]", description: "Switch terminal color theme" },
  {
    command: "/effort",
    args: "[level]",
    description: "Show or set reasoning effort (low/med/high)",
  },
  { command: "/cost", description: "Show token usage, costs, and budget status" },
  { command: "/mode", args: "[mode]", description: "Switch approval mode (ask/plan/auto/yolo)" },
  { command: "/undo", description: "Restore workspace files to previous checkpoint" },
  { command: "/git", description: "Show workspace git status and diff summary" },
  { command: "/tasks", description: "Show current task ledger plan and changed files" },
  { command: "/context", description: "Show token budget and context allocation" },
  { command: "/compact", args: "[focus]", description: "Trigger context history compaction (T1)" },
  {
    command: "/recall",
    args: "<query>",
    description: "Search session events and tool outputs via FTS5",
  },
  { command: "/review", args: "[flags]", description: "Run parallel code review on current diff" },
  { command: "/skills", args: "[subcmd]", description: "List, activate, or manage Agent Skills" },
  { command: "/mcp", args: "[subcmd]", description: "Inspect and manage MCP tool servers" },
  { command: "/platform", description: "List configured AI providers and endpoints" },
  { command: "/sessions", description: "Show current and recent session info" },
  { command: "/new", description: "Start a fresh session" },
  { command: "/quit", description: "Exit Rylow" },
];

export function getFilteredSuggestions(
  prefix: string,
  items: AutocompleteItem[] = DEFAULT_SLASH_COMMANDS,
): AutocompleteItem[] {
  if (!prefix?.startsWith("/")) return [];
  const query = prefix.toLowerCase();
  return items.filter(
    (item) =>
      item.command.toLowerCase().startsWith(query) ||
      item.command.toLowerCase().includes(query.replace(/^\//, "")) ||
      item.description.toLowerCase().includes(query.replace(/^\//, "")),
  );
}

export const autocompleteComponent: Component<AutocompleteState> = {
  id: "autocomplete",
  render(state: AutocompleteState, ctx?: RenderCtx): Line[] {
    const width = Math.max(ctx?.width || 80, 20);
    const boxWidth = Math.min(width, 100);
    const innerWidth = Math.max(10, boxWidth - 4);
    const filtered = state.items;

    if (filtered.length === 0) return [];

    const topBar = "─".repeat(boxWidth - 2);
    const bottomBar = "─".repeat(boxWidth - 2);

    const result: Line[] = [
      [
        { text: "╭─ Suggestions ", style: "border" },
        { text: topBar.slice(14), style: "border" },
        { text: "╮", style: "border" },
      ],
    ];

    const maxItems = Math.min(filtered.length, 6);
    const selectedIdx = Math.max(0, Math.min(state.selectedIndex, filtered.length - 1));

    for (let i = 0; i < maxItems; i++) {
      const item = filtered[i];
      if (!item) continue;
      const isSelected = i === selectedIdx;

      const cursor = isSelected ? "▶ " : "  ";
      const cursorStyle = isSelected ? "selector.cursor" : "text.subtle";
      const cmdStyle = isSelected ? "accent" : "text";

      const cmdText = item.args ? `${item.command} ${item.args}` : item.command;
      const descText = `  ${item.description}`;
      const fullText = `${cursor}${cmdText}${descText}`;
      const truncated =
        fullText.length > innerWidth ? `${fullText.slice(0, innerWidth - 3)}...` : fullText;
      const pad = " ".repeat(Math.max(0, innerWidth - truncated.length));

      result.push([
        { text: "│ ", style: "border" },
        { text: cursor, style: cursorStyle },
        { text: item.command, style: cmdStyle },
        item.args ? { text: ` ${item.args}`, style: "text.subtle" } : { text: "" },
        { text: descText, style: "text.subtle" },
        { text: pad },
        { text: " │", style: "border" },
      ]);
    }

    result.push([
      { text: "╰", style: "border" },
      { text: bottomBar, style: "border" },
      { text: "╯", style: "border" },
    ]);

    result.push([
      { text: "   ↑ ↓ Navigate   Tab Complete   Enter Run   Esc Dismiss", style: "text.subtle" },
    ]);

    return result;
  },

  handleInput(ev: InputEvent, state: AutocompleteState): AutocompleteItem | "dismiss" | null {
    if (ev.type !== "key" || ev.kind === "release") return null;

    if (ev.key === "escape") {
      return "dismiss";
    }

    const items = state.items;
    if (items.length === 0) return null;

    if (ev.key === "up") {
      if (state.selectedIndex > 0) {
        state.selectedIndex--;
      } else {
        state.selectedIndex = items.length - 1;
      }
      return null;
    }

    if (ev.key === "down") {
      if (state.selectedIndex < items.length - 1) {
        state.selectedIndex++;
      } else {
        state.selectedIndex = 0;
      }
      return null;
    }

    if (ev.key === "tab" || ev.key === "enter") {
      return items[state.selectedIndex] ?? null;
    }

    return null;
  },
};
