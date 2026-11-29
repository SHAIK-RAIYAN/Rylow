import {
  createInputModalState,
  createSelectorState,
  getInputModalCursorCol,
  getTheme,
  inputModalComponent,
  type RenderCtx,
  selectorComponent,
  stringWidth,
} from "@rylow/tui";
import { describe, expect, it } from "vitest";

function makeCtx(width = 80): RenderCtx {
  return {
    width,
    theme: getTheme("rylow-dark"),
    caps: {
      colorDepth: 24,
      unicode: "full",
      kittyKeyboard: true,
      synchronizedOutput: true,
      bracketedPaste: true,
      hyperlinks: true,
    },
  };
}

describe("Selector and Input Modal Widths (P05-T10)", () => {
  it("enforces every selector row width <= min(width - 1, 100) for widths 20, 40, 80, 100, 120", () => {
    const widths = [20, 40, 80, 100, 120];
    const items = [
      {
        id: "item1",
        label: "A very long item label that would easily overflow narrow terminals",
        badge: "EXPERIMENTAL",
        description:
          "Extremely detailed description explaining all the intricacies of this feature in depth",
      },
      {
        id: "item2",
        label: "Normal Item",
        description: "Some description",
      },
    ];

    for (const width of widths) {
      const maxAllowed = Math.min(width - 1, 100);
      const state = createSelectorState("Select an Option", items);
      const lines = selectorComponent.render(state, makeCtx(width));

      for (const line of lines) {
        const rowWidth = line.reduce((sum, span) => sum + stringWidth(span.text), 0);
        expect(rowWidth).toBeLessThanOrEqual(maxAllowed);
      }
    }
  });

  it("enforces empty selector row width <= min(width - 1, 100) for widths 20, 40, 80, 100, 120", () => {
    const widths = [20, 40, 80, 100, 120];
    for (const width of widths) {
      const maxAllowed = Math.min(width - 1, 100);
      const state = createSelectorState("Empty Selector", []);
      const lines = selectorComponent.render(state, makeCtx(width));

      for (const line of lines) {
        const rowWidth = line.reduce((sum, span) => sum + stringWidth(span.text), 0);
        expect(rowWidth).toBeLessThanOrEqual(maxAllowed);
      }
    }
  });

  it("a modal with a 200-character key at 80 columns has row width <= 79 and cursor column is inside the box", () => {
    const longKey = `sk-proj-${"A".repeat(192)}`; // 200 chars
    const ctx = makeCtx(80);

    // Test with cursor at the end
    const modalEnd = createInputModalState("Enter API Key", { masked: true });
    modalEnd.buffer = longKey;
    modalEnd.cursor = longKey.length;

    const linesEnd = inputModalComponent.render(modalEnd, ctx);
    for (const line of linesEnd) {
      const rowWidth = line.reduce((sum, span) => sum + stringWidth(span.text), 0);
      expect(rowWidth).toBeLessThanOrEqual(79);
    }

    const cursorColEnd = getInputModalCursorCol(modalEnd, ctx);
    // Box width is min(80 - 1, 100) = 79. Border right is at col 78.
    // Cursor col must be > 0 and strictly inside the box (< 78).
    expect(cursorColEnd).toBeGreaterThan(0);
    expect(cursorColEnd).toBeLessThan(78);

    // Test with cursor at the start
    const modalStart = createInputModalState("Enter API Key", { masked: true });
    modalStart.buffer = longKey;
    modalStart.cursor = 0;

    const linesStart = inputModalComponent.render(modalStart, ctx);
    for (const line of linesStart) {
      const rowWidth = line.reduce((sum, span) => sum + stringWidth(span.text), 0);
      expect(rowWidth).toBeLessThanOrEqual(79);
    }

    const cursorColStart = getInputModalCursorCol(modalStart, ctx);
    expect(cursorColStart).toBeGreaterThan(0);
    expect(cursorColStart).toBeLessThan(78);

    // Test unmasked with cursor in the middle
    const modalMid = createInputModalState("Enter Text", { masked: false });
    modalMid.buffer = longKey;
    modalMid.cursor = 100;

    const linesMid = inputModalComponent.render(modalMid, ctx);
    for (const line of linesMid) {
      const rowWidth = line.reduce((sum, span) => sum + stringWidth(span.text), 0);
      expect(rowWidth).toBeLessThanOrEqual(79);
    }

    const cursorColMid = getInputModalCursorCol(modalMid, ctx);
    expect(cursorColMid).toBeGreaterThan(0);
    expect(cursorColMid).toBeLessThan(78);
  });
});
