import type { InputEvent, Line } from "../renderer/interface.js";
import type { Component, RenderCtx } from "./types.js";
import { stringWidth, truncateLine } from "./utils.js";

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
  { command: "/undo", description: "Restore workspace files to previous checkpoint" },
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
  { command: "/context", description: "Show token budget and context allocation" },
  { command: "/compact", args: "[focus]", description: "Trigger context history compaction (T1)" },
  { command: "/recall", args: "<query>", description: "Search historical events via SQLite FTS5" },
  {
    command: "/memory",
    args: "[subcmd]",
    description: "View or manage project memory facts and decisions",
  },
  { command: "/init", description: "Analyze workspace and generate AGENTS.md rules" },
  { command: "/platform", description: "List configured AI providers and endpoints" },
  { command: "/provider", description: "Alias for /platform" },
  { command: "/sessions", description: "Show current and recent session info" },
  { command: "/resume", args: "[id]", description: "Resume previous session" },
  { command: "/new", description: "Start a fresh session" },
  { command: "/quit", description: "Exit Rylow" },
  { command: "/exit", description: "Alias for /quit" },
];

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
  const queryNoSlash = query.startsWith("/") ? query.slice(1) : query;

  interface ScoredItem {
    item: AutocompleteItem;
    rank: number; // 0: exact match, 1: prefix match, 2: substring match, 3: description match
    index: number;
  }

  const scored: ScoredItem[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item) continue;
    const cmd = item.command.toLowerCase();
    const desc = item.description.toLowerCase();

    if (cmd === query) {
      scored.push({ item, rank: 0, index: i });
    } else if (cmd.startsWith(query)) {
      scored.push({ item, rank: 1, index: i });
    } else if (queryNoSlash.length > 0 && cmd.includes(queryNoSlash)) {
      scored.push({ item, rank: 2, index: i });
    } else if (queryNoSlash.length > 0 && desc.includes(queryNoSlash)) {
      scored.push({ item, rank: 3, index: i });
    }
  }

  scored.sort((a, b) => {
    if (a.rank !== b.rank) {
      return a.rank - b.rank;
    }
    return a.index - b.index;
  });

  return scored.map((s) => s.item);
}

export const autocompleteComponent: Component<AutocompleteState> = {
  id: "autocomplete",
  render(state: AutocompleteState, ctx?: RenderCtx): Line[] {
    const width = ctx?.width || 80;
    const boxWidth = Math.min(Math.max(10, width - 1), 100);
    const innerWidth = Math.max(6, boxWidth - 4);
    const filtered = state.items;

    if (filtered.length === 0) return [];

    const title = " Suggestions ";
    const maxTitleLen = Math.max(0, boxWidth - 4);
    const safeTitle = stringWidth(title) > maxTitleLen ? truncateLine(title, maxTitleLen) : title;
    const topBarLen = Math.max(0, boxWidth - 3 - stringWidth(safeTitle) - 1);
    const topBar = "─".repeat(topBarLen);
    const bottomBar = "─".repeat(Math.max(0, boxWidth - 2));

    const result: Line[] = [
      [
        { text: "╭─", style: "border" },
        { text: safeTitle, style: "border" },
        { text: topBar, style: "border" },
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
      const actualIdx = startIdx + i;
      const isSelected = actualIdx === selectedIdx;

      const cursor = isSelected ? "▶ " : "  ";
      const cursorStyle = isSelected ? "accent" : "text.subtle";
      const cmdStyle = isSelected ? "accent" : "text";

      const cursorWidth = stringWidth(cursor);
      const avail = Math.max(0, innerWidth - cursorWidth);

      let cmdText = item.args ? `${item.command} ${item.args}` : item.command;
      let descText = `  ${item.description}`;

      if (stringWidth(cmdText) + stringWidth(descText) > avail) {
        if (stringWidth(cmdText) < avail) {
          descText = truncateLine(descText, avail - stringWidth(cmdText));
        } else {
          cmdText = truncateLine(cmdText, avail);
          descText = "";
        }
      }

      const used = stringWidth(cmdText) + stringWidth(descText);
      const pad = " ".repeat(Math.max(0, avail - used));

      result.push([
        { text: "│ ", style: "border" },
        { text: cursor, style: cursorStyle },
        { text: cmdText, style: cmdStyle },
        descText ? { text: descText, style: "text.subtle" } : { text: "" },
        { text: pad },
        { text: " │", style: "border" },
      ]);
    }

    result.push([
      { text: "╰", style: "border" },
      { text: bottomBar, style: "border" },
      { text: "╯", style: "border" },
    ]);

    const footerText = "   ↑ ↓ Navigate   Tab Complete   Enter Run   Esc Dismiss";
    const safeFooter =
      stringWidth(footerText) > boxWidth ? truncateLine(footerText, boxWidth) : footerText;
    result.push([{ text: safeFooter, style: "text.subtle" }]);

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
