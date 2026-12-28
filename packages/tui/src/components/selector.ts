import type { InputEvent, Line } from "../renderer/interface.js";
import { swatchSpans, swatchWidth, type ThemeSwatch } from "../theme/picker.js";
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
  /** The value in use now: marked with a check, and the cursor starts on it. */
  current?: boolean | undefined;
  description?: string | undefined;
  group?: string | undefined;
  /** Extra words the filter also searches (provider id, aliases) without showing them. */
  keywords?: string | undefined;
  /** A warning drawn after the description ("no tools"); only set when it is known to be true. */
  warn?: string | undefined;
  /** Color dots drawn after the label (the theme pickers). */
  swatch?: ThemeSwatch | undefined;
  /** Set on the item handed back when a hotkey (not Enter) chose it, e.g. "tab". */
  via?: string | undefined;
}

export interface SelectorState<T = string> {
  title: string;
  items: SelectorItem<T>[];
  selectedIndex: number;
  filterText: string;
  maxVisible?: number | undefined;
  /** Replaces the default key hints under the box. */
  footer?: string | undefined;
  /** Rank by fuzzy match (every word of the filter must match, in order, inside the item). */
  fuzzy?: boolean | undefined;
  /** Keys that choose the highlighted item like Enter but tag it (item.via = key name): "tab". */
  hotkeys?: string[] | undefined;
}

export function createSelectorState<T = string>(
  title: string,
  items: SelectorItem<T>[],
  maxVisible = 8,
): SelectorState<T> {
  return {
    title,
    items,
    selectedIndex: Math.max(
      0,
      items.findIndex((item) => item.current),
    ),
    filterText: "",
    maxVisible,
  };
}

/**
 * Score of a fuzzy match, higher is better; undefined when some word of the query does not
 * match. Words are matched independently as subsequences; a match at the start of a word, in
 * a run, or at the start of the text scores more.
 */
export function fuzzyScore(query: string, text: string): number | undefined {
  const hay = text.toLowerCase();
  let total = 0;
  for (const word of query.toLowerCase().split(/\s+/).filter(Boolean)) {
    const exact = hay.indexOf(word);
    if (exact !== -1) {
      const boundary = exact === 0 || /[^a-z0-9]/.test(hay[exact - 1] ?? "");
      total += 100 + (boundary ? 50 : 0) - Math.min(exact, 40);
      continue;
    }
    let pos = 0;
    let run = 0;
    let score = 0;
    for (const ch of word) {
      const at = hay.indexOf(ch, pos);
      if (at === -1) return undefined;
      run = at === pos ? run + 1 : 0;
      score += 4 + run * 3 + (at === 0 || /[^a-z0-9]/.test(hay[at - 1] ?? "") ? 6 : 0);
      pos = at + 1;
    }
    total += score;
  }
  return total;
}

export function getFilteredItems<T>(state: SelectorState<T>): SelectorItem<T>[] {
  if (!state.filterText) return state.items;
  if (state.fuzzy) {
    return state.items
      .map((item, index) => ({
        item,
        index,
        score: fuzzyScore(
          state.filterText,
          `${item.label} ${item.keywords ?? ""} ${item.description ?? ""} ${item.badge ?? ""}`,
        ),
      }))
      .filter(
        (r): r is { item: SelectorItem<T>; index: number; score: number } => r.score !== undefined,
      )
      .sort((a, b) => b.score - a.score || a.index - b.index)
      .map((r) => r.item);
  }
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
    // Items with a swatch line their dots up after the longest label.
    const swatchCols = Math.max(
      0,
      ...filtered.map((item) => (item.swatch ? swatchWidth(item.swatch) : 0)),
    );
    // When one item is current, every row keeps room for its check so descriptions line up.
    const markCols = filtered.some((item) => item.current) ? 2 : 0;
    const swatchLabelWidth = filtered.some((item) => item.swatch)
      ? Math.max(...filtered.map((item) => stringWidth(item.label)))
      : 0;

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
        if (!(state.fuzzy && state.filterText) && item.group && item.group !== lastGroup) {
          result.push(boxRow([{ text: item.group, style: "text.subtle" }], innerWidth));
        }
        lastGroup = item.group;
        const isSelected = startIdx + i === selectedIdx;
        const content: Line = [
          { text: isSelected ? "▶ " : "  ", style: isSelected ? "accent" : "text.subtle" },
          { text: item.label, style: isSelected ? "accent" : "text" },
        ];
        if (item.swatch) {
          const pad = Math.max(1, swatchLabelWidth - stringWidth(item.label) + 1);
          content.push({ text: " ".repeat(pad), style: "text" });
          content.push(...swatchSpans(item.swatch, ctx?.caps?.unicode === "ascii"));
        } else if (swatchLabelWidth > 0) {
          content.push({
            text: " ".repeat(
              Math.max(1, swatchLabelWidth - stringWidth(item.label) + 1) + swatchCols,
            ),
            style: "text",
          });
        }
        if (item.current) {
          content.push({ text: ctx?.caps?.unicode === "ascii" ? " *" : " ✓", style: "accent" });
        } else if (markCols) {
          content.push({ text: " ".repeat(markCols), style: "text" });
        }
        if (item.badge) content.push({ text: ` [${item.badge}]`, style: "status.segment.mode" });
        if (item.description) content.push({ text: `  ${item.description}`, style: "text.subtle" });
        if (item.warn) content.push({ text: `  ${item.warn}`, style: "status.segment.ctx.warn" });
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
            text: state.footer ?? "   ↑ ↓ Navigate   Enter Select   Esc Cancel   Type to filter",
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

    // Hotkeys: "tab" or "ctrl+<letter>"; they pick the highlighted item like Enter, tagged with the key.
    const keyName =
      ev.key === "char" && ev.ctrl && ev.text ? `ctrl+${ev.text.toLowerCase()}` : ev.key;
    if (state.hotkeys?.includes(keyName) && !ev.alt && !(ev.key === "tab" && ev.shift)) {
      const hit = filtered[Math.min(state.selectedIndex, filtered.length - 1)];
      return hit ? { ...hit, via: keyName } : null;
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
