import { describe, expect, it } from "vitest";
import {
  createQuestionState,
  handleQuestionInput,
  questionCardComponent,
} from "../src/components/question.js";
import type { RenderCtx } from "../src/components/types.js";
import { linesToString, lineWidth } from "../src/components/utils.js";
import type { InputEvent } from "../src/renderer/interface.js";
import { getTheme } from "../src/theme/themes/index.js";

const ctx = (width = 70, unicode: "full" | "ascii" = "full"): RenderCtx => ({
  width,
  rows: 30,
  theme: getTheme("rylow-dark"),
  caps: {
    colorDepth: 24,
    unicode,
    kittyKeyboard: false,
    synchronizedOutput: false,
    bracketedPaste: false,
    hyperlinks: false,
  },
});

const key = (
  k: Extract<InputEvent, { type: "key" }>["key"],
  text?: string,
  mods: Partial<{ ctrl: boolean; alt: boolean }> = {},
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
const ch = (c: string) => key("char", c);
const make = (over: Partial<Parameters<typeof createQuestionState>[0]> = {}) =>
  createQuestionState({
    question: "Which database should the service use?",
    options: [
      { label: "Postgres", description: "Relational, hosted" },
      { label: "SQLite", description: "Single file" },
      { label: "Redis" },
    ],
    ...over,
  });
const type = (s: ReturnType<typeof make>, text: string) => {
  for (const c of text) handleQuestionInput(ch(c), s);
};

describe("question card (UX2-I10)", () => {
  it("renders a Question card with numbered options and an Other row", () => {
    const rows = questionCardComponent.render(make(), ctx());
    const text = linesToString(rows);
    expect(text).toContain("Question");
    expect(text).toContain("Which database should the service use?");
    expect(text).toContain("1. Postgres");
    expect(text).toContain("Relational, hosted");
    expect(text).toContain("3. Redis");
    expect(text).toContain("4. Other: type your answer");
    expect(text).toContain("Esc skip");
    for (const r of rows) expect(lineWidth(r)).toBe(lineWidth(rows[0] ?? []));
  });

  it("no Other row when allowOther is false", () => {
    const text = linesToString(questionCardComponent.render(make({ allowOther: false }), ctx()));
    expect(text).not.toContain("Other");
  });

  it("a digit picks that option at once", () => {
    const s = make();
    expect(handleQuestionInput(ch("2"), s)).toEqual({ type: "answer", answers: ["SQLite"] });
  });

  it("arrows move (wrapping) and Enter takes the highlighted option", () => {
    const s = make();
    expect(handleQuestionInput(key("down"), s)).toBeNull();
    expect(s.selected).toBe(1);
    handleQuestionInput(key("up"), s);
    handleQuestionInput(key("up"), s);
    expect(s.selected).toBe(3);
    handleQuestionInput(key("down"), s);
    expect(handleQuestionInput(key("enter"), s)).toEqual({ type: "answer", answers: ["Postgres"] });
  });

  it("Esc skips", () => {
    expect(handleQuestionInput(key("escape"), make())).toEqual({ type: "skip" });
  });

  it("Other turns into an inline text field; Enter sends the text; Esc closes the field first", () => {
    const s = make();
    expect(handleQuestionInput(ch("4"), s)).toBeNull();
    expect(s.typing).toBe(true);
    type(s, "MySQL ok");
    const rows = questionCardComponent.render(s, ctx());
    expect(linesToString(rows)).toContain("Other: MySQL ok");
    const cursor = questionCardComponent.cursor(s, ctx());
    expect(cursor).not.toBeNull();
    // An empty field does not send.
    handleQuestionInput(key("backspace"), s);
    expect(s.otherText).toBe("MySQL o");
    expect(handleQuestionInput(key("escape"), s)).toBeNull();
    expect(s.typing).toBe(false);
    expect(questionCardComponent.cursor(s, ctx())).toBeNull();
    handleQuestionInput(key("enter"), s);
    expect(s.typing).toBe(true);
    expect(handleQuestionInput(key("enter"), s)).toEqual({ type: "answer", answers: ["MySQL o"] });
  });

  it("an empty Other field never sends", () => {
    const s = make();
    handleQuestionInput(ch("4"), s);
    expect(handleQuestionInput(key("enter"), s)).toBeNull();
    expect(s.typing).toBe(true);
  });

  it("multi-select: Space toggles, Enter submits the ticked options in order", () => {
    const s = make({ multiSelect: true });
    expect(handleQuestionInput(ch(" "), s)).toBeNull();
    handleQuestionInput(key("down"), s);
    handleQuestionInput(key("down"), s);
    handleQuestionInput(ch(" "), s);
    const text = linesToString(questionCardComponent.render(s, ctx()));
    expect(text).toContain("[✓] Postgres");
    expect(text).toContain("[ ] SQLite");
    expect(text).toContain("Space tick");
    expect(handleQuestionInput(key("enter"), s)).toEqual({
      type: "answer",
      answers: ["Postgres", "Redis"],
    });
  });

  it("multi-select can add an Other text to the ticks", () => {
    const s = make({ multiSelect: true });
    handleQuestionInput(ch("1"), s);
    handleQuestionInput(ch("4"), s);
    type(s, "Dynamo");
    handleQuestionInput(key("enter"), s);
    expect(s.typing).toBe(false);
    expect(handleQuestionInput(key("enter"), s)).toEqual({
      type: "answer",
      answers: ["Postgres", "Dynamo"],
    });
  });

  it("modified keys never decide anything", () => {
    const s = make();
    expect(handleQuestionInput(key("char", "1", { ctrl: true }), s)).toBeNull();
    expect(handleQuestionInput(key("char", "1", { alt: true }), s)).toBeNull();
  });

  it("is ASCII-safe and keeps its width on a narrow terminal", () => {
    const rows = questionCardComponent.render(make(), ctx(30, "ascii"));
    const text = linesToString(rows);
    expect(text).not.toMatch(/[╭╮╰╯│─❯✓]/);
    for (const r of rows) expect(lineWidth(r)).toBeLessThanOrEqual(30);
  });

  it("plain output lists numbered lines and reads a number or text", () => {
    const s = make();
    const text = linesToString(questionCardComponent.render(s, ctx(), { plain: true }));
    expect(text).toContain("Question: Which database should the service use?");
    expect(text).toContain("  1. Postgres - Relational, hosted");
    expect(text).toContain("type your own answer");
    const feed = (line: string) => {
      let r = null;
      for (const c of line) r = handleQuestionInput(ch(c), s, { plain: true });
      return r ?? handleQuestionInput(key("enter"), s, { plain: true });
    };
    expect(feed("3")).toEqual({ type: "answer", answers: ["Redis"] });
    expect(feed("something else")).toEqual({ type: "answer", answers: ["something else"] });
    expect(feed("s")).toEqual({ type: "skip" });
    expect(feed("9")).toBeNull();
  });
});
