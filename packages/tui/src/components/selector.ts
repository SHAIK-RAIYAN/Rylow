import type { InputEvent, Line } from "../renderer/interface.js";
import type { Component, RenderCtx } from "./types.js";
import {
  boxRow,
  boxWidthFor,
  getPreviousGraphemeOffset,
  lineWidth,
  stringWidth,
  truncateLine,
} from "./utils.js";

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
    const boxWidth = boxWidthFor(width);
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
    // No filter: nothing between the bar and the corner (no stray "─ ─╮").
    const filterStr = state.filterText ? ` [Filter: ${state.filterText}] ` : "";
    // Header: "╭─ " + title + " " + bar + filter + "─╮" spans exactly boxWidth.
    const filterLine = truncateLine([{ text: filterStr }], Math.max(1, boxWidth - 8));
    const filterShown = filterLine[0]?.text ?? "";
    const title = truncateLine(
      [{ text: titleStr, style: "accent" }],
      Math.max(0, boxWidth - 6 - stringWidth(filterShown)),
    );
    const topBarLength = Math.max(0, boxWidth - 6 - lineWidth(title) - stringWidth(filterShown));
    const bottomBar = "─".repeat(boxWidth - 2);

    const result: Line[] = [
      [
        { text: "╭─ ", style: "border" },
        ...title,
        { text: ` ${"─".repeat(topBarLength)}`, style: "border" },
        { text: filterShown, style: state.filterText ? "prompt.text" : "border" },
        { text: "─╮", style: "border" },
      ],
    ];

    if (visibleItems.length === 0) {
      result.push(
        boxRow([{ text: " (no matching items found)", style: "text.subtle" }], innerWidth),
      );
    } else {
      let lastGroup: string | undefined;
      for (let i = 0; i < visibleItems.length; i++) {
        const item = visibleItems[i];
        if (!item) continue;
        // A heading whenever the group changes (and at the top of the window).
        if (item.group && item.group !== lastGroup) {
          result.push(boxRow([{ text: item.group, style: "text.subtle" }], innerWidth));
        }
        lastGroup = item.group;
        const isSelected = startIdx + i === selectedIdx;
        const content: Line = [
          { text: isSelected ? "▶ " : "  ", style: isSelected ? "accent" : "text.subtle" },
          { text: item.label, style: isSelected ? "accent" : "text" },
        ];
        if (item.badge) content.push({ text: ` [${item.badge}]`, style: "status.segment.mode" });
        if (item.description) content.push({ text: `  ${item.description}`, style: "text.subtle" });
        result.push(boxRow(content, innerWidth, "│", isSelected ? "bg.selection" : undefined));
      }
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
            text: "   ↑ ↓ Navigate   Enter Select   Esc Cancel   Type to filter",
            style: "text.subtle",
          },
        ],
        boxWidth,
      ),
    );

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
      // Nothing matches the filter: stay open (Esc cancels), never close by accident.
      return filtered[Math.min(state.selectedIndex, filtered.length - 1)] ?? null;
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
        state.filterText = state.filterText.slice(
          0,
          getPreviousGraphemeOffset(state.filterText, state.filterText.length),
        );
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
