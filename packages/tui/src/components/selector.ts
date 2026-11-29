import type { InputEvent, Line } from "../renderer/interface.js";
import type { Component, RenderCtx } from "./types.js";
import { stringWidth, truncateLine } from "./utils.js";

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
    const width = ctx?.width || 80;
    const boxWidth = Math.min(Math.max(10, width - 1), 100);
    const innerWidth = Math.max(6, boxWidth - 4);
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
    let filterStr = state.filterText ? ` [Filter: ${state.filterText}] ` : " ";
    const maxFilterWidth = Math.max(1, boxWidth - 10);
    if (stringWidth(filterStr) > maxFilterWidth) {
      filterStr = truncateLine(filterStr, maxFilterWidth);
    }
    const maxTitleWidth = Math.max(0, boxWidth - 6 - stringWidth(filterStr));
    const safeTitle =
      stringWidth(titleStr) > maxTitleWidth ? truncateLine(titleStr, maxTitleWidth) : titleStr;
    const topBarLength = Math.max(
      0,
      boxWidth - 6 - stringWidth(safeTitle) - stringWidth(filterStr),
    );
    const topBar = "─".repeat(topBarLength);
    const bottomBar = "─".repeat(Math.max(0, boxWidth - 2));

    const result: Line[] = [
      [
        { text: "╭─ ", style: "border" },
        { text: safeTitle, style: "accent" },
        { text: ` ${topBar}`, style: "border" },
        { text: filterStr, style: state.filterText ? "prompt.text" : "border" },
        { text: "─╮", style: "border" },
      ],
    ];

    if (visibleItems.length === 0) {
      const msg = "  (no matching items found)";
      const availWidth = Math.max(0, boxWidth - 4);
      const safeMsg = stringWidth(msg) > availWidth ? truncateLine(msg, availWidth) : msg;
      const padding = " ".repeat(Math.max(0, availWidth - stringWidth(safeMsg)));
      result.push([
        { text: "│ ", style: "border" },
        { text: safeMsg, style: "text.subtle" },
        { text: padding },
        { text: " │", style: "border" },
      ]);
    } else {
      for (let i = 0; i < visibleItems.length; i++) {
        const item = visibleItems[i];
        if (!item) continue;
        const actualIdx = startIdx + i;
        const isSelected = actualIdx === selectedIdx;

        const cursor = isSelected ? "▶ " : "  ";
        const cursorStyle = isSelected ? "accent" : "text.subtle";
        const labelStyle = isSelected ? "accent" : "text";

        const cursorWidth = stringWidth(cursor);
        const avail = Math.max(0, innerWidth - cursorWidth);

        let badgeText = item.badge ? ` [${item.badge}]` : "";
        let descText = item.description ? `  ${item.description}` : "";
        let labelText = item.label;

        if (stringWidth(labelText) + stringWidth(badgeText) + stringWidth(descText) > avail) {
          const needed = stringWidth(labelText) + stringWidth(badgeText);
          if (needed < avail) {
            descText = truncateLine(descText, avail - needed);
          } else {
            descText = "";
            if (stringWidth(labelText) < avail) {
              badgeText = truncateLine(badgeText, avail - stringWidth(labelText));
            } else {
              badgeText = "";
              labelText = truncateLine(labelText, avail);
            }
          }
        }

        const used = stringWidth(labelText) + stringWidth(badgeText) + stringWidth(descText);
        const padding = " ".repeat(Math.max(0, avail - used));

        result.push([
          { text: "│ ", style: "border" },
          { text: cursor, style: cursorStyle },
          { text: labelText, style: labelStyle },
          badgeText ? { text: badgeText, style: "status.segment.mode" } : { text: "" },
          descText ? { text: descText, style: "text.subtle" } : { text: "" },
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

    const footerText = "   ↑ ↓ Navigate   Enter Select   Esc Cancel   Type to filter";
    const safeFooter =
      stringWidth(footerText) > boxWidth ? truncateLine(footerText, boxWidth) : footerText;
    result.push([
      {
        text: safeFooter,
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
