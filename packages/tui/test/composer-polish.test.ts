import { describe, expect, it } from "vitest";
import {
  type ComposerState,
  composerComponent,
  createComposerState,
  expandPastes,
  getComposerCursorPosition,
  lineEndOf,
  lineStartOf,
  nextWordOffset,
  previousWordOffset,
} from "../src/components/composer.js";
import type { RenderCtx } from "../src/components/types.js";
import { linesToString, lineWidth } from "../src/components/utils.js";
import type { InputEvent } from "../src/renderer/interface.js";
import { getTheme } from "../src/theme/themes/index.js";

const ctx = (width = 60): RenderCtx => ({
  width,
  theme: getTheme("rylow-dark"),
  caps: {
    colorDepth: 24,
    unicode: "full",
    kittyKeyboard: false,
    synchronizedOutput: false,
    bracketedPaste: false,
    hyperlinks: false,
  },
});

const key = (
  k: Extract<InputEvent, { type: "key" }>["key"],
  mods: Partial<{ ctrl: boolean; alt: boolean; shift: boolean }> = {},
  text?: string,
): InputEvent => ({
  type: "key",
  key: k,
  ctrl: false,
  alt: false,
  shift: false,
  meta: false,
  kind: "press",
  ...(text !== undefined ? { text } : {}),
  ...mods,
});
const ch = (c: string, mods: Partial<{ ctrl: boolean; alt: boolean }> = {}) => key("char", mods, c);
const send = (state: ComposerState, ev: InputEvent, width = 60) =>
  composerComponent.handleInput?.(ev, state, ctx(width)) as string | null;
const typeText = (state: ComposerState, text: string) => {
  for (const c of text) send(state, ch(c));
};
const at = (text: string): ComposerState => {
  const s = createComposerState();
  s.buffer = text;
  s.cursor = text.length;
  return s;
};

describe("history draft stash (P12-T07)", () => {
  it("Up stashes the draft, Down past the newest entry restores it", () => {
    const s = createComposerState();
    s.history = ["one", "two"];
    typeText(s, "draft");
    send(s, key("up"));
    expect(s.buffer).toBe("two");
    send(s, key("up"));
    expect(s.buffer).toBe("one");
    send(s, key("down"));
    expect(s.buffer).toBe("two");
    send(s, key("down"));
    expect(s.buffer).toBe("draft");
    expect(s.cursor).toBe(5);
    send(s, key("down"));
    expect(s.buffer).toBe("draft");
  });

  it("an empty draft comes back empty, and submitting clears the stash", () => {
    const s = createComposerState();
    s.history = ["one"];
    send(s, key("up"));
    send(s, key("down"));
    expect(s.buffer).toBe("");
    typeText(s, "x");
    send(s, key("up"));
    expect(send(s, key("enter"))).toBe("one");
    expect(s.draft).toBeUndefined();
  });
});

describe("editing keys (P12-T07)", () => {
  it("Ctrl+W and Alt+Backspace delete the word before the cursor", () => {
    const a = at("hello big world");
    send(a, ch("w", { ctrl: true }));
    expect(a.buffer).toBe("hello big ");
    send(a, ch("w", { ctrl: true }));
    expect(a.buffer).toBe("hello ");
    const b = at("path/to/file.ts  ");
    send(b, key("backspace", { alt: true }));
    expect(b.buffer).toBe("path/to/file.");
    expect(b.cursor).toBe(b.buffer.length);
  });

  it("word movement: Ctrl+Left/Right and Alt+B/F", () => {
    const s = at("one two  three");
    send(s, key("left", { ctrl: true }));
    expect(s.cursor).toBe(9);
    send(s, key("left", { ctrl: true }));
    expect(s.cursor).toBe(4);
    send(s, ch("b", { alt: true }));
    expect(s.cursor).toBe(0);
    send(s, key("right", { ctrl: true }));
    expect(s.cursor).toBe(3);
    send(s, ch("f", { alt: true }));
    expect(s.cursor).toBe(7);
    send(s, key("right", { ctrl: true }));
    send(s, key("right", { ctrl: true }));
    expect(s.cursor).toBe(s.buffer.length);
    expect(previousWordOffset("", 0)).toBe(0);
    expect(nextWordOffset("abc", 3)).toBe(3);
  });

  it("word movement handles accents and emoji without splitting them", () => {
    const s = at("café 😀 naïve");
    send(s, key("left", { ctrl: true }));
    expect(s.buffer.slice(s.cursor)).toBe("naïve");
    send(s, key("left", { ctrl: true }));
    expect(s.buffer.slice(s.cursor)).toBe("café 😀 naïve");
  });

  it("Ctrl+A / Ctrl+E go to the start and end of the current line", () => {
    const s = at("first\nsecond line\nthird");
    s.cursor = s.buffer.indexOf("cond");
    send(s, ch("a", { ctrl: true }));
    expect(s.cursor).toBe(6);
    send(s, ch("e", { ctrl: true }));
    expect(s.cursor).toBe(s.buffer.indexOf("\nthird"));
    expect(lineStartOf("a\nb", 3)).toBe(2);
    expect(lineEndOf("a\nb", 0)).toBe(1);
  });

  it("Ctrl+U deletes to the start of the line and Ctrl+K to its end, leaving other lines alone", () => {
    const s = at("first\nsecond line\nthird");
    s.cursor = s.buffer.indexOf("ond");
    send(s, ch("u", { ctrl: true }));
    expect(s.buffer).toBe("first\nond line\nthird");
    expect(s.cursor).toBe(6);
    s.cursor = 9;
    send(s, ch("k", { ctrl: true }));
    expect(s.buffer).toBe("first\nond\nthird");
  });

  it("uses the real terminal width for wrapped Home/End (the handler gets the render ctx)", () => {
    const s = at("a".repeat(70));
    s.cursor = 65;
    send(s, key("home"), 30);
    expect(s.cursor).toBeGreaterThan(40);
    expect(s.cursor).toBeLessThan(65);
  });
});

describe("pasted text (P12-T07)", () => {
  it("tabs stay tabs in the buffer and the submitted text, and are drawn as 4 columns", () => {
    const s = createComposerState();
    send(s, { type: "paste", text: "a\tb\n\tc" });
    expect(s.buffer).toBe("a\tb\n\tc");
    const rows = composerComponent.render(s, ctx(40));
    expect(linesToString(rows)).toContain("a    b");
    // What is measured is what is drawn: every row keeps the box width.
    for (const l of rows) expect(lineWidth(l)).toBe(39);
    expect(send(s, key("enter"))).toBe("a\tb\n\tc");
  });

  it("a paste of more than 10 lines collapses to a chip and expands on submit", () => {
    const s = createComposerState();
    const big = Array.from({ length: 120 }, (_, i) => `line ${i}`).join("\n");
    typeText(s, "see: ");
    send(s, { type: "paste", text: big });
    expect(s.buffer).toBe("see: [Pasted text #1 · 120 lines]");
    const rendered = composerComponent.render(s, ctx());
    expect(linesToString(rendered)).toContain("[Pasted text #1 · 120 lines]");
    const chip = rendered.flat().find((span) => span.text === "[Pasted text #1 · 120 lines]");
    expect(chip?.style).toBe("prompt.chip");
    expect(expandPastes(s)).toBe(`see: ${big}`);
    const sent = send(s, key("enter"));
    expect(sent).toBe(`see: ${big}`);
    // The full text is what history holds, and the chip table is cleared.
    expect(s.history[s.history.length - 1]).toBe(`see: ${big}`);
    expect(s.pastes).toBeUndefined();
    expect(s.buffer).toBe("");
  });

  it("3 lines stay as typed; 4 collapse", () => {
    const three = Array.from({ length: 3 }, (_, i) => `l${i}`).join("\n");
    const a = createComposerState();
    send(a, { type: "paste", text: three });
    expect(a.buffer).toBe(three);
    const b = createComposerState();
    send(b, { type: "paste", text: `${three}\nl3` });
    expect(b.buffer).toBe("[Pasted text #1 · 4 lines]");
  });

  it("two pastes of the same size get distinct chips and each expands to its own text", () => {
    const mk = (p: string) => Array.from({ length: 12 }, (_, i) => `${p}${i}`).join("\n");
    const s = createComposerState();
    send(s, { type: "paste", text: mk("a") });
    typeText(s, " and ");
    send(s, { type: "paste", text: mk("b") });
    expect(s.buffer).toBe("[Pasted text #1 · 12 lines] and [Pasted text #2 · 12 lines]");
    expect(expandPastes(s)).toBe(`${mk("a")} and ${mk("b")}`);
  });

  it("Backspace and Delete remove a whole chip", () => {
    const text = Array.from({ length: 12 }, (_, i) => `x${i}`).join("\n");
    const s = createComposerState();
    typeText(s, "ab ");
    send(s, { type: "paste", text });
    send(s, key("backspace"));
    expect(s.buffer).toBe("ab ");
    send(s, { type: "paste", text });
    s.cursor = 3;
    send(s, key("delete"));
    expect(s.buffer).toBe("ab ");
  });

  it("a chip edited into other text is plain text and is not expanded", () => {
    const text = Array.from({ length: 12 }, (_, i) => `x${i}`).join("\n");
    const s = createComposerState();
    send(s, { type: "paste", text });
    s.cursor = 3;
    send(s, ch("X"));
    expect(expandPastes(s)).toBe("[PaXsted text #1 · 12 lines]");
  });
});

describe("render is pure and the handler owns the scroll offset (P12-T07)", () => {
  it("render never changes the state, even with the cursor far below the visible rows", () => {
    const s = createComposerState();
    s.buffer = Array.from({ length: 20 }, (_, i) => `row ${i}`).join("\n");
    s.cursor = s.buffer.length;
    s.scrollOffset = 0;
    const before = JSON.stringify(s);
    composerComponent.render(s, ctx());
    composerComponent.render(s, ctx(30));
    expect(JSON.stringify(s)).toBe(before);
  });

  it("the handler stores the offset so the cursor stays inside the box", () => {
    const s = createComposerState();
    for (let i = 0; i < 20; i++) {
      typeText(s, `row ${i}`);
      send(s, key("enter", { shift: true }, "\n"));
    }
    expect(s.scrollOffset).toBeGreaterThan(0);
    const pos = getComposerCursorPosition(s, ctx());
    expect(pos?.row).toBeGreaterThanOrEqual(1);
    expect(pos?.row).toBeLessThanOrEqual(6);
    // Moving the cursor to the top scrolls back.
    for (let i = 0; i < 20; i++) send(s, key("up"));
    expect(s.scrollOffset).toBe(0);
    const top = getComposerCursorPosition(s, ctx());
    expect(top?.row).toBe(1);
    const lines = composerComponent.render(s, ctx());
    expect(linesToString(lines)).toContain("row 0");
  });
});

describe("placeholder and running state (P12-T07)", () => {
  it("the empty composer shows the planned placeholder in prompt.placeholder", () => {
    const lines = composerComponent.render(createComposerState(), ctx(80));
    const row = lines[1] ?? [];
    expect(linesToString([row])).toContain("> Ask anything, or / for commands");
    expect(row.find((s) => s.text.startsWith("Ask anything"))?.style).toBe("prompt.placeholder");
    for (const l of lines) expect(lineWidth(l)).toBe(79);
  });

  it("the border is the accent when focused and muted while a turn runs, with a queue hint", () => {
    const idle = composerComponent.render(createComposerState(), ctx());
    expect(idle[0]?.[0]?.style).toBe("border.focus");
    const running = composerComponent.render({ ...createComposerState(), running: true }, ctx());
    // One hint rule: the working row owns "esc to interrupt".
    expect(linesToString(running)).not.toContain("interrupt");
    expect(running[0]?.[0]?.style).toBe("border.default");
    expect(linesToString(running)).toContain("Enter to queue");
    expect(linesToString(running)).not.toContain("Ask rylow");
    // Typed text is still shown, dimmed.
    const typing = composerComponent.render({ ...at("hello"), running: true }, ctx());
    expect(typing[1]?.find((s) => s.text === "hello")?.style).toBe("text.muted");
  });
});
