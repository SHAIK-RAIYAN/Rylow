import { describe, expect, it } from "vitest";
import { autocompleteComponent, DEFAULT_SLASH_COMMANDS } from "../src/components/autocomplete.js";
import {
  createInputModalState,
  getInputModalCursorCol,
  inputModalComponent,
} from "../src/components/input-modal.js";
import { createSelectorState, selectorComponent } from "../src/components/selector.js";
import type { RenderCtx } from "../src/components/types.js";
import { lineWidth } from "../src/components/utils.js";
import { rylowDarkTheme } from "../src/theme/index.js";

const ctx = (width: number): RenderCtx => ({
  width,
  theme: rylowDarkTheme,
  caps: {
    synchronizedOutput: false,
    kittyKeyboard: false,
    bracketedPaste: false,
    hyperlinks: false,
    colorDepth: 0,
    unicode: "full",
  },
});

const WIDTHS = [20, 40, 80, 100, 120];

describe("selector, autocomplete and input modal fit their width (P05-T10)", () => {
  it("every selector row is at most min(width - 1, 100) columns, borders aligned", () => {
    for (const width of WIDTHS) {
      for (const filterText of ["", "son"]) {
        const state = createSelectorState(
          `Trust this folder? ${"C:\\very\\long\\path".repeat(4)}`,
          [
            { id: "a", label: "Sonnet", badge: "recommended", description: "A".repeat(150) },
            { id: "b", label: "中文模型 ✅", description: "wide" },
          ],
        );
        state.filterText = filterText;
        const lines = selectorComponent.render(state, ctx(width));
        const box = Math.min(width - 1, 100);
        for (const line of lines) expect(lineWidth(line)).toBeLessThanOrEqual(box);
        // Header, item rows and bottom border are exactly the box width.
        const boxRows = lines.slice(0, -1);
        for (const line of boxRows) expect(lineWidth(line)).toBe(box);
      }
    }
  });

  it("the empty-list row pads to the box width", () => {
    const state = createSelectorState("Pick", [{ id: "a", label: "alpha" }]);
    state.filterText = "zzz";
    const lines = selectorComponent.render(state, ctx(80));
    const empty = lines.find((l) => l.some((s) => s.text.includes("no matching")));
    expect(empty && lineWidth(empty)).toBe(79);
  });

  it("autocomplete rows are clipped to the box", () => {
    for (const width of WIDTHS) {
      const lines = autocompleteComponent.render(
        { prefix: "/", items: DEFAULT_SLASH_COMMANDS, selectedIndex: 0 },
        ctx(width),
      );
      const box = Math.min(width - 1, 100);
      for (const line of lines) expect(lineWidth(line)).toBeLessThanOrEqual(box);
      for (const line of lines) {
        for (const span of line) expect(span.style).not.toBe("selector.cursor");
      }
    }
  });

  it("a 200-character key scrolls horizontally inside an 80-column modal", () => {
    const state = createInputModalState("API key", { masked: false });
    state.buffer = `sk-${"x".repeat(196)}9`;
    state.cursor = state.buffer.length;
    const lines = inputModalComponent.render(state, ctx(80));
    for (const line of lines) expect(lineWidth(line)).toBeLessThanOrEqual(79);
    const row = lines[1]?.map((s) => s.text).join("") ?? "";
    expect(row).toContain("…");
    expect(row).toContain("x9");
    const col = getInputModalCursorCol(state, ctx(80));
    expect(col).toBeGreaterThan(4);
    expect(col).toBeLessThan(78);

    // Cursor at the start: the window scrolls back, the right side is clipped.
    state.cursor = 0;
    const start =
      inputModalComponent
        .render(state, ctx(80))[1]
        ?.map((s) => s.text)
        .join("") ?? "";
    expect(start).toContain(">  sk-");
    expect(getInputModalCursorCol(state, ctx(80))).toBe(5);
  });

  it("masks by grapheme count", () => {
    const state = createInputModalState("Secret", { masked: true });
    state.buffer = "a😀b";
    state.cursor = state.buffer.length;
    const row =
      inputModalComponent
        .render(state, ctx(80))[1]
        ?.map((s) => s.text)
        .join("") ?? "";
    expect(row).toContain(">  •••");
    expect(row).not.toContain("••••");
    expect(getInputModalCursorCol(state, ctx(80))).toBe(8);
  });
});
