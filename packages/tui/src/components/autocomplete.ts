import type { InputEvent, Line } from "../renderer/interface.js";
import type { Component, RenderCtx } from "./types.js";
import { boxRow, boxWidthFor, truncateLine } from "./utils.js";

export interface AutocompleteItem {
  command: string;
  description: string;
  args?: string | undefined;
  /** Another name for this command: left out of the bare "/" list, found once typed. */
  aliasOf?: string | undefined;
}

export interface AutocompleteState {
  prefix: string;
  items: AutocompleteItem[];
  selectedIndex: number;
  /** What the list holds: slash commands (default) or workspace files for an @mention. */
  kind?: "command" | "file" | undefined;
}

/**
 * Every slash command, most used first. Descriptions are plain words, at most
 * 50 characters, and say what the command does for the person.
 */
export const DEFAULT_SLASH_COMMANDS: AutocompleteItem[] = [
  { command: "/help", args: "[topic]", description: "Help and keyboard shortcuts" },
  { command: "/model", args: "[id]", description: "Choose the AI model" },
  { command: "/mode", args: "[mode]", description: "When Rylow asks before acting" },
  { command: "/connect", args: "[provider]", description: "Add a provider: free, key or local" },
  { command: "/voice", args: "[subcmd]", description: "Talk instead of typing" },
  { command: "/undo", args: "[list]", description: "Restore files Rylow changed" },
  { command: "/diff", description: "Your uncommitted changes" },
  { command: "/resume", args: "[id]", description: "Continue an earlier chat" },
  { command: "/new", description: "Start a new chat" },
  { command: "/compact", args: "[focus]", description: "Shorten the chat to free up space" },
  { command: "/theme", args: "[name]", description: "21 themes, dark and light" },
  { command: "/settings", args: "[search]", description: "All settings" },
  { command: "/effort", args: "[level]", description: "How hard the model thinks" },
  { command: "/status", description: "Model, mode, folder and context" },
  { command: "/context", description: "How full the context is" },
  { command: "/cost", description: "What this chat has cost" },
  { command: "/init", description: "Write an AGENTS.md for this project" },
  { command: "/recall", args: "<query>", description: "Search earlier parts of this chat" },
  { command: "/memory", args: "[subcmd]", description: "What Rylow remembers" },
  { command: "/sessions", description: "Recent chats in this folder" },
  { command: "/tasks", description: "The current plan and changed files" },
  { command: "/agents", args: "[cancel <id>]", description: "Helper agents, or stop one" },
  { command: "/git", description: "Branch, changes and recent commits" },
  { command: "/review", args: "[flags]", description: "Have AI models review your changes" },
  { command: "/skills", args: "[subcmd]", description: "List, load or block skills" },
  { command: "/mcp", args: "[subcmd]", description: "Connected tool servers" },
  { command: "/export", args: "[file]", description: "Save this chat as Markdown" },
  { command: "/copy", description: "Copy the last answer" },
  { command: "/platform", description: "Choose a provider and its model" },
  { command: "/logout", args: "[provider]", description: "Remove a saved API key" },
  { command: "/setup", description: "Run the first-time setup again" },
  { command: "/quit", description: "Exit Rylow" },
  { command: "/clear", description: "Same as /new", aliasOf: "/new" },
  { command: "/login", args: "[provider]", description: "Same as /connect", aliasOf: "/connect" },
  { command: "/todo", description: "Same as /tasks", aliasOf: "/tasks" },
  { command: "/provider", description: "Same as /platform", aliasOf: "/platform" },
  { command: "/exit", description: "Same as /quit", aliasOf: "/quit" },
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
  // A bare "/" lists each command once; aliases show up as soon as a letter is typed.
  if (bare === "") return items.filter((item) => !item.aliasOf);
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

    const isFile = state.kind === "file";
    const heading = isFile ? "╭─ Files " : "╭─ Commands ";
    const topBar = "─".repeat(boxWidth - 2);
    const bottomBar = "─".repeat(boxWidth - 2);

    const result: Line[] = [
      [
        { text: heading, style: "border" },
        { text: topBar.slice(heading.length - 1), style: "border" },
        { text: "╮", style: "border" },
      ],
    ];

    // Up to 10 rows, fewer on a short terminal so the prompt stays on screen.
    const fit = ctx?.rows ? Math.max(4, ctx.rows - 14) : 10;
    const maxVis = Math.min(filtered.length, 10, fit);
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
      if (item.args && !isFile) content.push({ text: ` ${item.args}`, style: "text.subtle" });
      if (item.description) content.push({ text: `  ${item.description}`, style: "text.subtle" });
      result.push(boxRow(content, innerWidth, "│", isSelected ? "bg.selection" : undefined));
    }

    const below = filtered.length - (startIdx + visibleItems.length);
    if (below > 0) {
      result.push(boxRow([{ text: `  ↓ ${below} more`, style: "text.subtle" }], innerWidth, "│"));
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
            text: isFile
              ? "   ↑↓ move · Tab/Enter insert · Esc close"
              : "   ↑↓ move · Tab complete · Enter run · Esc close",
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
    // The row render highlights: a stale index past the end means the last item.
    const selected = Math.max(0, Math.min(state.selectedIndex, items.length - 1));

    if (ev.key === "up") {
      state.selectedIndex = selected > 0 ? selected - 1 : items.length - 1;
      return null;
    }

    if (ev.key === "down") {
      state.selectedIndex = selected < items.length - 1 ? selected + 1 : 0;
      return null;
    }

    if (ev.key === "tab" || ev.key === "enter") {
      return items[selected] ?? null;
    }

    return null;
  },
};
