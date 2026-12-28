import {
  createSelectorState,
  fuzzyScore,
  getFilteredItems,
  getTheme,
  type InputEvent,
  lineWidth,
  type RenderCtx,
  type SelectorItem,
  selectorComponent,
} from "@rylow/tui";
import { describe, expect, it } from "vitest";

const ctx = (width = 80): RenderCtx =>
  ({
    width,
    theme: getTheme("rylow-dark"),
    caps: {
      colorDepth: 24,
      unicode: "full",
      synchronizedOutput: false,
      kittyKeyboard: false,
      bracketedPaste: false,
      hyperlinks: false,
    },
  }) as unknown as RenderCtx;

const key = (k: string, extra: Partial<InputEvent & { type: "key" }> = {}): InputEvent =>
  ({
    type: "key",
    key: k,
    ctrl: false,
    alt: false,
    shift: false,
    meta: false,
    kind: "press",
    ...extra,
  }) as InputEvent;

const items: SelectorItem[] = [
  { id: "a", label: "claude-sonnet-5-5", keywords: "anthropic tools", group: "Ready" },
  { id: "b", label: "gemini-3.8-flash", keywords: "google free tools", group: "Free" },
  { id: "c", label: "qwen3-coder:30b", keywords: "ollama local", group: "Ready", warn: "no tools" },
];
const text = (lines: ReturnType<typeof selectorComponent.render>) =>
  lines.map((l) => l.map((s) => s.text).join("")).join("\n");

describe("selector v2: fuzzy search, hotkeys, footer (UX2-P05)", () => {
  it("fuzzy: every word must match; prefixes and word starts rank first", () => {
    expect(fuzzyScore("son", "claude-sonnet-5-5")).toBeGreaterThan(0);
    expect(fuzzyScore("cs5", "claude-sonnet-5-5")).toBeDefined();
    expect(fuzzyScore("zzz", "claude-sonnet-5-5")).toBeUndefined();
    expect(fuzzyScore("free gem", "gemini-3.8-flash google free")).toBeDefined();
    expect(fuzzyScore("gem", "gemini")).toBeGreaterThan(fuzzyScore("gem", "xx-ugem") ?? 0);
  });

  it("filters and ranks by fuzzy match, searching keywords too", () => {
    const state = createSelectorState("Model", items);
    state.fuzzy = true;
    state.filterText = "local";
    expect(getFilteredItems(state).map((i) => i.id)).toEqual(["c"]);
    state.filterText = "free";
    expect(getFilteredItems(state).map((i) => i.id)).toEqual(["b"]);
    state.filterText = "ge fl";
    expect(getFilteredItems(state).map((i) => i.id)).toEqual(["b"]);
  });

  it("plain (non-fuzzy) selectors still filter by substring", () => {
    const state = createSelectorState("Pick", items);
    state.filterText = "cs5";
    expect(getFilteredItems(state)).toEqual([]);
  });

  it("a hotkey picks the highlighted item and tags it; Enter does not tag", () => {
    const state = createSelectorState("Model", items);
    state.hotkeys = ["tab", "ctrl+s"];
    state.selectedIndex = 1;
    const viaTab = selectorComponent.handleInput?.(key("tab"), state) as SelectorItem;
    expect(viaTab).toMatchObject({ id: "b", via: "tab" });
    const viaCtrl = selectorComponent.handleInput?.(
      key("char", { ctrl: true, text: "s" } as never),
      state,
    ) as SelectorItem;
    expect(viaCtrl).toMatchObject({ id: "b", via: "ctrl+s" });
    const viaEnter = selectorComponent.handleInput?.(key("enter"), state) as SelectorItem;
    expect(viaEnter.id).toBe("b");
    expect(viaEnter.via).toBeUndefined();
    // Shift+Tab is not the hotkey.
    expect(selectorComponent.handleInput?.(key("tab", { shift: true }), state)).toBeNull();
  });

  it("typing 's' still searches: it is never a hotkey", () => {
    const state = createSelectorState("Model", items);
    state.hotkeys = ["tab", "ctrl+s"];
    expect(selectorComponent.handleInput?.(key("char", { text: "s" } as never), state)).toBeNull();
    expect(state.filterText).toBe("s");
  });

  it("renders the custom footer, the warning, and group headings", () => {
    const state = createSelectorState("Model", items);
    state.footer = "   Enter Use + save   Tab This session";
    const out = text(selectorComponent.render(state, ctx(80)));
    expect(out).toContain("Enter Use + save   Tab This session");
    expect(out).not.toContain("Type to filter");
    expect(out).toContain("no tools");
    expect(out).toContain("Ready");
    expect(out).toContain("Free");
  });

  it("hides group headings while a fuzzy search is active", () => {
    const state = createSelectorState("Model", items);
    state.fuzzy = true;
    state.filterText = "o";
    const out = text(selectorComponent.render(state, ctx(80)));
    expect(out).not.toMatch(/│ Ready/);
  });

  it("never draws a row wider than the box", () => {
    const state = createSelectorState("Model", items);
    state.footer = "   Enter Use + save   Tab This session   Esc Cancel   Type to search";
    for (const line of selectorComponent.render(state, ctx(40))) {
      expect(lineWidth(line)).toBeLessThanOrEqual(40);
    }
  });
});

describe("selector: the current item (UX5-D02)", () => {
  const withCurrent: SelectorItem[] = [
    { id: "dark", label: "dark" },
    { id: "light", label: "light", current: true },
    { id: "nord", label: "nord" },
  ];

  it("opens with the cursor on the current item", () => {
    expect(createSelectorState("Theme", withCurrent).selectedIndex).toBe(1);
    expect(createSelectorState("Theme", items).selectedIndex).toBe(0);
  });

  it("marks the current item with a check instead of a word", () => {
    const out = text(selectorComponent.render(createSelectorState("Theme", withCurrent), ctx()));
    expect(out).toContain("▶ light ✓");
    expect(out).not.toContain("current");
    const ascii = { ...ctx(), caps: { ...ctx().caps, unicode: "ascii" } } as RenderCtx;
    expect(
      text(selectorComponent.render(createSelectorState("Theme", withCurrent), ascii)),
    ).toContain("light *");
  });
});
