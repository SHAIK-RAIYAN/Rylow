import { describe, expect, it } from "vitest";
import { type ApprovalCardProps, approvalCardComponent } from "../src/components/approval.js";
import { type AutocompleteState, autocompleteComponent } from "../src/components/autocomplete.js";
import { composerComponent, createComposerState } from "../src/components/composer.js";
import {
  createInputModalState,
  getInputModalCursorCol,
  inputModalComponent,
} from "../src/components/input-modal.js";
import {
  createQuestionState,
  handleQuestionInput,
  questionCardComponent,
} from "../src/components/question.js";
import type { RenderCtx } from "../src/components/types.js";
import { linesToString, lineWidth } from "../src/components/utils.js";
import type { InputEvent } from "../src/renderer/interface.js";
import { getTheme } from "../src/theme/themes/index.js";

const ctx = (width = 70): RenderCtx => ({
  width,
  rows: 30,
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

const key = (k: Extract<InputEvent, { type: "key" }>["key"], text?: string): InputEvent => ({
  type: "key",
  key: k,
  ctrl: false,
  alt: false,
  shift: false,
  meta: false,
  kind: "press",
  ...(text !== undefined ? { text } : {}),
});

describe("composer: overlapping highlights (UX4-TUI-10)", () => {
  it("an @ typed right before a paste chip does not draw the chip text twice", () => {
    const s = createComposerState();
    composerComponent.handleInput?.(key("char", "@"), s, ctx(80));
    composerComponent.handleInput?.({ type: "paste", text: "a\nb\nc\nd\ne" }, s, ctx(80));
    expect(s.buffer).toBe("@[Pasted text #1 · 5 lines]");
    const lines = composerComponent.render(s, ctx(80));
    const box = lineWidth(lines[0] ?? []);
    for (const l of lines) expect(lineWidth(l)).toBe(box);
    const text = linesToString(lines);
    expect(text.split("[Pasted").length - 1).toBe(1);
    expect(text).toContain("@[Pasted text #1 · 5 lines]");
  });
});

describe("approval: model text is cleaned (UX4-TUI-11)", () => {
  const props = (over: Partial<ApprovalCardProps>): ApprovalCardProps => ({
    tool: "shell",
    args: { command: "ls" },
    risk: "R2",
    cwd: "/work",
    ...over,
  });

  it("strips escape sequences from the description", () => {
    const text = linesToString(
      approvalCardComponent.render(
        props({ args: { command: "ls", description: "safe \x1b[8mhidden\x1b[0m step" } }),
        ctx(),
      ),
    );
    expect(text).not.toContain("\x1b");
    expect(text).toContain("safe hidden step");
  });

  it("strips escape sequences from the cwd argument", () => {
    const text = linesToString(
      approvalCardComponent.render(
        props({ args: { command: "ls", cwd: "/tmp/\x1b[8mevil\x1b[0m" } }),
        ctx(),
      ),
    );
    expect(text).not.toContain("\x1b");
    expect(text).toContain("in /tmp/evil");
  });
});

describe("question card (UX4-TUI-12/13/14)", () => {
  const base = () =>
    createQuestionState({
      question: "Pick one",
      options: [{ label: "A" }, { label: "B" }],
    });

  it("a multi-line question keeps every row inside the box", () => {
    const s = createQuestionState({
      question: "First line\nSecond line",
      options: [{ label: "A" }, { label: "B" }],
    });
    const lines = questionCardComponent.render(s, ctx());
    const box = lineWidth(lines[0] ?? []);
    for (const l of lines) {
      expect(l.some((sp) => sp.text.includes("\n"))).toBe(false);
      expect(lineWidth(l)).toBe(box);
    }
    const text = linesToString(lines);
    expect(text).toContain("First line");
    expect(text).toContain("Second line");
  });

  it("a long emoji answer in the Other field is never cut inside a surrogate pair", () => {
    const s = base();
    s.selected = 2;
    s.typing = true;
    s.otherText = "😀".repeat(80);
    const lines = questionCardComponent.render(s, ctx(71));
    const text = linesToString(lines);
    expect(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text),
    ).toBe(false);
    const box = lineWidth(lines[0] ?? []);
    for (const l of lines) expect(lineWidth(l)).toBe(box);
    const cur = questionCardComponent.cursor(s, ctx(71));
    expect(cur).not.toBeNull();
    expect(cur?.col).toBeLessThanOrEqual(box - 2);
  });

  it("no options and no Other: Up/Down leave the selection a number", () => {
    const s = createQuestionState({ question: "?", options: [], allowOther: false });
    expect(handleQuestionInput(key("down"), s)).toBeNull();
    expect(handleQuestionInput(key("up"), s)).toBeNull();
    expect(Number.isNaN(s.selected)).toBe(false);
    expect(handleQuestionInput(key("escape"), s)).toEqual({ type: "skip" });
  });
});

describe("autocomplete: stale selection (UX4-TUI-15)", () => {
  const state = (): AutocompleteState => ({
    prefix: "/",
    items: [
      { command: "/a", description: "a" },
      { command: "/b", description: "b" },
    ],
    selectedIndex: 5,
  });

  it("Enter takes the row that is drawn highlighted (the last one)", () => {
    expect(autocompleteComponent.handleInput?.(key("enter"), state())).toEqual({
      command: "/b",
      description: "b",
    });
  });

  it("Up from a stale index moves to the row above the highlighted one", () => {
    const s = state();
    autocompleteComponent.handleInput?.(key("up"), s);
    expect(s.selectedIndex).toBe(0);
  });
});

describe("input modal: long paste (UX4-TUI-16)", () => {
  it("keeps the cursor at the end of a long CJK paste inside the box", () => {
    const s = createInputModalState("Key");
    inputModalComponent.handleInput?.({ type: "paste", text: "漢".repeat(20000) }, s);
    const lines = inputModalComponent.render(s, ctx(60));
    const box = lineWidth(lines[0] ?? []);
    for (const l of lines) expect(lineWidth(l)).toBe(box);
    const col = getInputModalCursorCol(s, ctx(60));
    expect(col).toBeGreaterThan(4);
    expect(col).toBeLessThan(box - 1);
  });
});
