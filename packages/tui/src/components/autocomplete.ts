import type { InputEvent, Line } from "../renderer/interface.js";
import type { Component, RenderCtx } from "./types.js";
import { boxRow, boxWidthFor, truncateLine } from "./utils.js";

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
  {
    command: "/help",
    args: "[topic]",
    description: "Show documentation, keyboard shortcuts, and guides",
  },
  {
    command: "/model",
    args: "[id]",
    description: "Select or switch LLM model with interactive selector",
  },
  {
    command: "/theme",
    args: "[name]",
    description: "Switch terminal color theme (dark, tokyo-night, nord, ...)",
  },
  {
    command: "/effort",
    args: "[level]",
    description: "Select reasoning effort (minimal/low/medium/high/max)",
  },
  {
    command: "/mode",
    args: "[mode]",
    description: "Switch approval mode (ask/plan/auto-edit/auto/yolo)",
  },
  {
    command: "/login",
    args: "[provider]",
    description: "Configure API key and authenticate provider",
  },
  {
    command: "/logout",
    args: "[provider]",
    description: "Remove stored credentials for a provider",
  },
  { command: "/setup", description: "Run first-launch setup wizard" },
  {
    command: "/settings",
    args: "[key] [value]",
    description: "View or configure user and workspace settings",
  },
  { command: "/cost", description: "Show token usage, costs, and budget status" },
  {
    command: "/undo",
    args: "[list]",
    description: "Restore the latest checkpoint; repeat to go further back",
  },
  { command: "/git", description: "Show workspace git status, staged diff, and commits" },
  { command: "/tasks", description: "Show task ledger plan, objective, and modified files" },
  { command: "/todo", description: "Alias for /tasks" },
  {
    command: "/review",
    args: "[flags]",
    description: "Run multi-model code review against git diff",
  },
  { command: "/skills", args: "[subcmd]", description: "List, load, trust, or block Agent Skills" },
  {
    command: "/mcp",
    args: "[subcmd]",
    description: "Inspect and manage MCP tool servers",
  },
  {
    command: "/agents",
    args: "[cancel <id>]",
    description: "Monitor running subagents, or cancel one",
  },
  { command: "/context", description: "Show token budget and context allocation" },
  { command: "/compact", args: "[focus]", description: "Trigger context history compaction (T1)" },
  { command: "/recall", args: "<query>", description: "Search historical events via SQLite FTS5" },
  {
    command: "/memory",
    args: "[subcmd]",
    description: "View or manage project memory facts and decisions",
  },
  { command: "/init", description: "Analyze workspace and generate AGENTS.md rules" },
  { command: "/platform", description: "Choose a provider: log in, or pick one of its models" },
  { command: "/provider", description: "Alias for /platform" },
  { command: "/sessions", description: "Show current and recent session info" },
  { command: "/resume", args: "[id]", description: "Resume previous session" },
  { command: "/new", description: "Start a fresh session" },
  { command: "/quit", description: "Exit Rylow" },
  { command: "/exit", description: "Alias for /quit" },
];

/**
 * Slash-command suggestions for a typed prefix, ranked by command name only:
 * exact match first, then prefix matches, then substring matches (each
 * group keeps the list order). Descriptions are not matched, so "/re" does
 * not suggest /effort for the word "reasoning".
 */
export function getFilteredSuggestions(
  prefix: string,
  items: AutocompleteItem[] = DEFAULT_SLASH_COMMANDS,
): AutocompleteItem[] {
  if (!prefix?.startsWith("/")) return [];
  const trimmed = prefix.trimStart();
  if (trimmed.includes(" ")) {
    return [];
  }
  const query = trimmed.toLowerCase();
  const bare = query.replace(/^\//, "");
  const exact: AutocompleteItem[] = [];
  const startsWith: AutocompleteItem[] = [];
  const contains: AutocompleteItem[] = [];
  for (const item of items) {
    const command = item.command.toLowerCase();
    if (command === query) exact.push(item);
    else if (command.startsWith(query)) startsWith.push(item);
    else if (command.includes(bare)) contains.push(item);
  }
  return [...exact, ...startsWith, ...contains];
}

/**
 * True when the text's first word is exactly one of the commands, so Enter
 * should run what was typed rather than the highlighted suggestion.
 */
export function isKnownCommand(
  text: string,
  items: AutocompleteItem[] = DEFAULT_SLASH_COMMANDS,
): boolean {
  const name = text.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  return items.some((item) => item.command.toLowerCase() === name);
}

export const autocompleteComponent: Component<AutocompleteState> = {
  id: "autocomplete",
  render(state: AutocompleteState, ctx?: RenderCtx): Line[] {
    const width = Math.max(ctx?.width || 80, 20);
    const boxWidth = boxWidthFor(width);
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

    const maxVis = Math.min(filtered.length, 6);
    const selectedIdx = Math.max(0, Math.min(state.selectedIndex, filtered.length - 1));

    // Scroll window calculation so active cursor is always visible
    let startIdx = 0;
    if (selectedIdx >= maxVis) {
      startIdx = selectedIdx - maxVis + 1;
    }
    const visibleItems = filtered.slice(startIdx, startIdx + maxVis);

    for (let i = 0; i < visibleItems.length; i++) {
      const item = visibleItems[i];
      if (!item) continue;
      const isSelected = startIdx + i === selectedIdx;
      const content: Line = [
        { text: isSelected ? "▶ " : "  ", style: isSelected ? "accent" : "text.subtle" },
        { text: item.command, style: isSelected ? "accent" : "text" },
      ];
      if (item.args) content.push({ text: ` ${item.args}`, style: "text.subtle" });
      content.push({ text: `  ${item.description}`, style: "text.subtle" });
      result.push(boxRow(content, innerWidth, "│", isSelected ? "bg.selection" : undefined));
    }

    result.push([
      { text: "╰", style: "border" },
      { text: bottomBar, style: "border" },
      { text: "╯", style: "border" },
    ]);

    result.push(
      truncateLine(
        [
          {
            text: "   ↑ ↓ Navigate   Tab Complete   Enter Run   Esc Dismiss",
            style: "text.subtle",
          },
        ],
        boxWidth,
      ),
    );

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
