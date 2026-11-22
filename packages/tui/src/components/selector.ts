import type { InputEvent, Line } from "../renderer/interface.js";
import type { Component, RenderCtx } from "./types.js";

export interface SelectorItem<T = string> {
  id: T;
  label: string;
  badge?: string | undefined;
  description?: string | undefined;
  group?: string | undefined;
}

export interface SelectorState<T = string> {
  title: string;
  items: SelectorItem<T>[];
  selectedIndex: number;
  filterText: string;
  maxVisible?: number | undefined;
}

export function createSelectorState<T = string>(
  title: string,
  items: SelectorItem<T>[],
  maxVisible = 8,
): SelectorState<T> {
  return {
    title,
    items,
    selectedIndex: 0,
    filterText: "",
    maxVisible,
  };
}

export function getFilteredItems<T>(state: SelectorState<T>): SelectorItem<T>[] {
  if (!state.filterText) return state.items;
  const q = state.filterText.toLowerCase();
  return state.items.filter(
    (item) =>
      item.label.toLowerCase().includes(q) ||
      item.description?.toLowerCase().includes(q) ||
      item.badge?.toLowerCase().includes(q),
  );
}

export const selectorComponent: Component<SelectorState<unknown>> = {
  id: "selector",
  render(state: SelectorState<unknown>, ctx?: RenderCtx): Line[] {
    const width = Math.max(ctx?.width || 80, 20);
    const boxWidth = Math.min(width, 100);
    const innerWidth = Math.max(10, boxWidth - 4);
    const filtered = getFilteredItems(state);
    const maxVis = state.maxVisible ?? 8;

    // Clamp selectedIndex
    const selectedIdx = Math.max(
      0,
      Math.min(state.selectedIndex, Math.max(0, filtered.length - 1)),
    );

    // Scroll window calculation
    let startIdx = 0;
    if (selectedIdx >= maxVis) {
      startIdx = selectedIdx - maxVis + 1;
    }
    const visibleItems = filtered.slice(startIdx, startIdx + maxVis);

    const titleStr = state.title;
    const filterStr = state.filterText ? ` [Filter: ${state.filterText}] ` : " ";
    const topBarLength = Math.max(0, boxWidth - 4 - titleStr.length - filterStr.length);
    const topBar = "─".repeat(topBarLength);
    const bottomBar = "─".repeat(boxWidth - 2);

    const result: Line[] = [
      [
        { text: "╭─ ", style: "border" },
        { text: titleStr, style: "accent" },
        { text: ` ${topBar}`, style: "border" },
        { text: filterStr, style: state.filterText ? "prompt.text" : "border" },
        { text: "─╮", style: "border" },
      ],
    ];

    if (visibleItems.length === 0) {
      const msg = "  (no matching items found)";
      const padding = " ".repeat(Math.max(0, innerWidth - msg.length));
      result.push([
        { text: "│", style: "border" },
        { text: msg, style: "text.subtle" },
        { text: padding },
        { text: "│", style: "border" },
      ]);
    } else {
      for (let i = 0; i < visibleItems.length; i++) {
        const item = visibleItems[i];
        if (!item) continue;
        const actualIdx = startIdx + i;
        const isSelected = actualIdx === selectedIdx;

        const cursor = isSelected ? "▶ " : "  ";
        const cursorStyle = isSelected ? "selector.cursor" : "text.subtle";
        const labelStyle = isSelected ? "accent" : "text";

        let badgeText = "";
        if (item.badge) {
          badgeText = ` [${item.badge}]`;
        }

        let descText = "";
        if (item.description) {
          descText = `  ${item.description}`;
        }

        const leftContent = `${cursor}${item.label}${badgeText}${descText}`;
        const truncated =
          leftContent.length > innerWidth
            ? `${leftContent.slice(0, innerWidth - 3)}...`
            : leftContent;
        const padding = " ".repeat(Math.max(0, innerWidth - truncated.length));

        result.push([
          { text: "│ ", style: "border" },
          { text: cursor, style: cursorStyle },
          { text: item.label, style: labelStyle },
          item.badge ? { text: badgeText, style: "status.segment.mode" } : { text: "" },
          item.description ? { text: descText, style: "text.subtle" } : { text: "" },
          { text: padding },
          { text: " │", style: "border" },
        ]);
      }
    }

    result.push([
      { text: "╰", style: "border" },
      { text: bottomBar, style: "border" },
      { text: "╯", style: "border" },
    ]);

    result.push([
      {
        text: "   ↑ ↓ Navigate   Enter Select   Esc Cancel   Type to filter",
        style: "text.subtle",
      },
    ]);

    return result;
  },

  handleInput(
    ev: InputEvent,
    state: SelectorState<unknown>,
  ): SelectorItem<unknown> | null | "cancel" {
    if (ev.type !== "key" || ev.kind === "release") return null;

    const filtered = getFilteredItems(state);

    if (ev.key === "escape") {
      return "cancel";
    }

    if (ev.key === "enter") {
      const selected = filtered[state.selectedIndex];
      return selected ?? "cancel";
    }

    if (ev.key === "up") {
      if (state.selectedIndex > 0) {
        state.selectedIndex--;
      } else if (filtered.length > 0) {
        state.selectedIndex = filtered.length - 1;
      }
      return null;
    }

    if (ev.key === "down") {
      if (state.selectedIndex < filtered.length - 1) {
        state.selectedIndex++;
      } else {
        state.selectedIndex = 0;
      }
      return null;
    }

    if (ev.key === "backspace") {
      if (state.filterText.length > 0) {
        state.filterText = state.filterText.slice(0, -1);
        state.selectedIndex = 0;
      }
      return null;
    }

    if (ev.key === "char" && !ev.ctrl && !ev.alt && ev.text) {
      state.filterText += ev.text;
      state.selectedIndex = 0;
      return null;
    }

    return null;
  },
};
