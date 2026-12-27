import { describe, expect, it } from "vitest";
import {
  type ComposerState,
  clearDraft,
  composerComponent,
  composerMaxRows,
  createComposerState,
  expandPastes,
  findHistoryMatch,
  getComposerCursorPosition,
  historySearchLine,
  stripInvisibleControls,
} from "../src/components/composer.js";
import type { RenderCtx } from "../src/components/types.js";
import { linesToString, lineWidth } from "../src/components/utils.js";
import type { InputEvent } from "../src/renderer/interface.js";
import { getTheme } from "../src/theme/themes/index.js";

const ctx = (width = 60, rows?: number): RenderCtx => ({
  width,
  rows,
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
const ctrl = (c: string) => ch(c, { ctrl: true });
const alt = (c: string) => ch(c, { alt: true });
const send = (s: ComposerState, ev: InputEvent, width = 60, rows?: number) =>
  composerComponent.handleInput?.(ev, s, ctx(width, rows)) as string | null;
const typeText = (s: ComposerState, text: string) => {
  for (const c of text) send(s, ch(c));
};
const at = (text: string, cursor = text.length): ComposerState => {
  const s = createComposerState();
  s.buffer = text;
  s.cursor = cursor;
  return s;
};
const lines = (n: number, prefix = "line") =>
  Array.from({ length: n }, (_, i) => `${prefix} ${i}`).join("\n");

describe("readline editing keys (UX2-I01)", () => {
  it("Ctrl+K kills to the end of the line and Ctrl+Y yanks it back", () => {
    const s = at("hello world", 5);
    send(s, ctrl("k"));
    expect(s.buffer).toBe("hello");
    expect(s.killRing).toBe(" world");
    send(s, ctrl("a"));
    send(s, ctrl("y"));
    expect(s.buffer).toBe(" worldhello");
  });

  it("Ctrl+K at the end of a line joins the next line", () => {
    const s = at("one\ntwo", 3);
    send(s, ctrl("k"));
    expect(s.buffer).toBe("onetwo");
  });

  it("Ctrl+U kills to the start of the line only, and repeated kills extend one ring entry", () => {
    const s = at("first\nsecond line", 17);
    send(s, ctrl("w"));
    send(s, ctrl("w"));
    expect(s.buffer).toBe("first\n");
    expect(s.killRing).toBe("second line");
    const t = at("first\nsecond", 12);
    send(t, ctrl("u"));
    expect(t.buffer).toBe("first\n");
    expect(t.killRing).toBe("second");
  });

  it("a kill after another key starts a new ring entry", () => {
    const s = at("aa bb", 5);
    send(s, ctrl("w"));
    send(s, ch("x"));
    send(s, ctrl("w"));
    expect(s.killRing).toBe("x");
  });

  it("Alt+D and Ctrl+Delete delete the word ahead; Alt+B/F and Ctrl+Left/Right move by word", () => {
    const s = at("alpha beta gamma", 0);
    send(s, alt("d"));
    expect(s.buffer).toBe(" beta gamma");
    expect(s.killRing).toBe("alpha");
    const m = at("alpha beta gamma", 0);
    send(m, alt("f"));
    expect(m.cursor).toBe(5);
    send(m, key("right", { ctrl: true }));
    expect(m.cursor).toBe(10);
    send(m, key("left", { ctrl: true }));
    expect(m.cursor).toBe(6);
    send(m, alt("b"));
    expect(m.cursor).toBe(0);
    const d = at("alpha beta", 0);
    send(d, key("delete", { ctrl: true }));
    expect(d.buffer).toBe(" beta");
  });

  it("Home and End go to the start and end of the row as drawn", () => {
    const s = at("one\ntwo three", 6);
    send(s, key("home"));
    expect(s.cursor).toBe(4);
    send(s, key("end"));
    expect(s.cursor).toBe(13);
  });

  it("Up and Down move between lines first and keep the column through a short line", () => {
    const s = at("abcdef\nab\nabcdef", 16);
    send(s, key("up"));
    send(s, key("up"));
    expect(s.cursor).toBe(6);
    send(s, key("down"));
    send(s, key("down"));
    expect(s.cursor).toBe(16);
  });

  it("history is only used from the top or bottom row", () => {
    const s = createComposerState();
    s.history = ["old one", "old two\nsecond"];
    typeText(s, "x\ny");
    send(s, key("up")); // row 1 -> row 0
    expect(s.buffer).toBe("x\ny");
    send(s, key("up")); // top: history
    expect(s.buffer).toBe("old two\nsecond");
    send(s, key("up")); // multi-line entry: moves inside it first
    expect(s.buffer).toBe("old two\nsecond");
    send(s, key("up"));
    expect(s.buffer).toBe("old one");
    send(s, key("down"));
    send(s, key("down")); // bottom row of the multi-line entry
    send(s, key("down"));
    expect(s.buffer).toBe("x\ny");
  });

  it("places the cursor after wide characters and across wrapped rows", () => {
    const s = at("日本語");
    const pos = getComposerCursorPosition(s, ctx());
    expect(pos).toEqual({ row: 1, col: 2 + 2 + 6 });
    const e = at("a😀b");
    expect(getComposerCursorPosition(e, ctx())?.col).toBe(2 + 2 + 4);
    const w = at("x".repeat(70));
    const wp = getComposerCursorPosition(w, ctx(40));
    expect(wp?.row).toBeGreaterThan(1);
  });

  it("grows with the text up to 40% of the rows, then scrolls with the cursor visible", () => {
    expect(composerMaxRows({ maxVisibleLines: undefined }, { rows: 40 })).toBe(14);
    expect(composerMaxRows({ maxVisibleLines: undefined }, { rows: 10 })).toBe(3);
    const s = createComposerState();
    const c = ctx(60, 20);
    expect(composerComponent.render(s, c).length).toBe(3);
    s.buffer = lines(3);
    s.cursor = s.buffer.length;
    expect(composerComponent.render(s, c).length).toBe(5);
    s.buffer = lines(30);
    s.cursor = s.buffer.length;
    send(s, ch("z"), 60, 20);
    const rows = composerComponent.render(s, c);
    // 20 rows * 40% = 8, less the two borders = 6 text rows.
    expect(rows.length).toBe(8);
    const pos = getComposerCursorPosition(s, c);
    expect(pos?.row).toBeGreaterThanOrEqual(1);
    expect(pos?.row).toBeLessThanOrEqual(6);
    // Submitting shrinks it back.
    send(s, key("enter"), 60, 20);
    expect(composerComponent.render(s, c).length).toBe(3);
  });
});

describe("paste chips (UX2-I02)", () => {
  it("a paste over 3 lines becomes a numbered chip with the line count; 3 lines stay text", () => {
    const s = createComposerState();
    send(s, { type: "paste", text: lines(3) });
    expect(s.buffer).toBe(lines(3));
    const c = createComposerState();
    send(c, { type: "paste", text: lines(300) });
    expect(c.buffer).toBe("[Pasted text #1 · 300 lines]");
    expect(expandPastes(c)).toBe(lines(300));
  });

  it("a long single line collapses over 800 characters", () => {
    const s = createComposerState();
    send(s, { type: "paste", text: "q".repeat(800) });
    expect(s.buffer).toBe("q".repeat(800));
    const t = createComposerState();
    send(t, { type: "paste", text: "q".repeat(801) });
    expect(t.buffer).toBe("[Pasted text #1 · 801 chars]");
  });

  it("chips are numbered in order and each expands to its own text", () => {
    const s = createComposerState();
    send(s, { type: "paste", text: lines(5, "a") });
    typeText(s, " vs ");
    send(s, { type: "paste", text: lines(6, "b") });
    expect(s.buffer).toBe("[Pasted text #1 · 5 lines] vs [Pasted text #2 · 6 lines]");
    const sent = send(s, key("enter"));
    expect(sent).toBe(`${lines(5, "a")} vs ${lines(6, "b")}`);
    // Numbering starts over for the next draft.
    send(s, { type: "paste", text: lines(5) });
    expect(s.buffer).toBe("[Pasted text #1 · 5 lines]");
  });

  it("the cursor jumps over a chip and one Backspace or Delete removes it", () => {
    const s = createComposerState();
    typeText(s, "ab ");
    send(s, { type: "paste", text: lines(9) });
    typeText(s, " cd");
    const chip = "[Pasted text #1 · 9 lines]";
    expect(s.buffer).toBe(`ab ${chip} cd`);
    s.cursor = 3 + chip.length;
    send(s, key("left"));
    expect(s.cursor).toBe(3);
    send(s, key("right"));
    expect(s.cursor).toBe(3 + chip.length);
    // Never inside the chip, whatever moves the cursor.
    s.cursor = 3;
    send(s, key("right", { alt: true }));
    expect(s.cursor === 3 || s.cursor >= 3 + chip.length).toBe(true);
    s.cursor = 3 + chip.length;
    send(s, key("backspace"));
    expect(s.buffer).toBe("ab  cd");
    expect(s.cursor).toBe(3);
  });

  it("a word delete never cuts a chip in half", () => {
    const s = createComposerState();
    typeText(s, "x ");
    send(s, { type: "paste", text: lines(9) });
    send(s, ctrl("w"));
    expect(s.buffer).toBe("x ");
  });

  it("pasted file paths stay as text, however many lines", () => {
    const s = createComposerState();
    const paths = [
      "C:\\Users\\me\\a.png",
      "C:\\Users\\me\\b.png",
      "/tmp/c.png",
      "~/d.png",
      "./e.png",
    ];
    send(s, { type: "paste", text: paths.join("\n") });
    expect(s.buffer).toBe(paths.join("\n"));
  });

  it("one pasted line with its line break does not add an empty line", () => {
    const s = createComposerState();
    send(s, { type: "paste", text: "npm test\n" });
    expect(s.buffer).toBe("npm test");
  });

  it("a multi-line paste never submits", () => {
    const s = createComposerState();
    const sent = send(s, { type: "paste", text: "a\nb\nc\nd\ne\n" });
    expect(sent).toBeNull();
  });

  it("the chip is drawn in the chip style", () => {
    const s = createComposerState();
    send(s, { type: "paste", text: lines(9) });
    const spans = composerComponent.render(s, ctx()).flat();
    expect(spans.find((x) => x.text === "[Pasted text #1 · 9 lines]")?.style).toBe("prompt.chip");
  });
});

describe("invisible characters (UX2-I03)", () => {
  it("removes bidi controls, zero-width spaces and the BOM but keeps normal unicode", () => {
    const evil = "ab\u202Ecd\u200Bef\u2066g\u2069\uFEFFh\u200F";
    expect(stripInvisibleControls(evil)).toBe("abcdefgh");
    expect(stripInvisibleControls("日本語 café ñ 🎉")).toBe("日本語 café ñ 🎉");
  });

  it("keeps ZWJ inside an emoji sequence and removes a stray one", () => {
    const family = "👨\u200D👩\u200D👧";
    expect(stripInvisibleControls(family)).toBe(family);
    expect(stripInvisibleControls("a\u200Db")).toBe("ab");
  });

  it("submit strips them, also inside a pasted chip", () => {
    const s = createComposerState();
    typeText(s, "x\u202E");
    send(s, { type: "paste", text: `${lines(5)}\u200B` });
    const sent = send(s, key("enter"));
    expect(sent).toBe(`x${lines(5)}`);
    expect(s.history[s.history.length - 1]).toBe(`x${lines(5)}`);
  });
});

describe("Esc Esc and Ctrl+Z (UX2-I04)", () => {
  it("two Esc within 500 ms clear the draft; Up brings it back", () => {
    let now = 1000;
    const s = at("my long draft");
    s.clock = () => now;
    s.history = ["older"];
    send(s, key("escape"));
    expect(s.buffer).toBe("my long draft");
    now += 300;
    send(s, key("escape"));
    expect(s.buffer).toBe("");
    send(s, key("up"));
    expect(s.buffer).toBe("my long draft");
    // Once only: the next Up is history.
    clearDraft(s);
    send(s, key("up"));
    expect(s.buffer).toBe("my long draft");
    clearDraft(s);
    send(s, key("up"));
    send(s, key("up"));
    expect(s.buffer).toBe("older");
  });

  it("Esc, a pause and Esc again do not clear", () => {
    let now = 0;
    const s = at("draft");
    s.clock = () => now;
    send(s, key("escape"));
    now += 600;
    send(s, key("escape"));
    expect(s.buffer).toBe("draft");
    send(s, key("left"));
    now += 100;
    send(s, key("escape"));
    expect(s.buffer).toBe("draft");
  });

  it("Ctrl+Z restores the last cleared draft once, chips included", () => {
    const s = createComposerState();
    send(s, { type: "paste", text: lines(8) });
    typeText(s, " tail");
    clearDraft(s);
    expect(s.buffer).toBe("");
    send(s, ctrl("z"));
    expect(s.buffer).toBe("[Pasted text #1 · 8 lines] tail");
    expect(expandPastes(s)).toBe(`${lines(8)} tail`);
    clearDraft(s);
    send(s, ctrl("z"));
    send(s, ctrl("z"));
    expect(s.buffer).toBe("[Pasted text #1 · 8 lines] tail");
  });

  it("Ctrl+Z does not overwrite a draft that is being typed", () => {
    const s = at("keep");
    s.clearedDraft = { buffer: "old" };
    send(s, ctrl("z"));
    expect(s.buffer).toBe("keep");
  });
});

describe("distinct prompt styling (UX2-I05)", () => {
  it("a leading /command is drawn in the accent style; a path is not", () => {
    const s = at("/model gpt");
    const spans = composerComponent.render(s, ctx()).flat();
    expect(spans.find((x) => x.text === "/model")?.style).toBe("accent");
    const p = at("/usr/bin/node run");
    const plain = composerComponent.render(p, ctx()).flat();
    expect(plain.some((x) => x.style === "accent")).toBe(false);
  });

  it("@file mentions are styled", () => {
    const s = at("look at @src/a.ts and mail me@x.com");
    const spans = composerComponent.render(s, ctx()).flat();
    expect(spans.find((x) => x.text === "@src/a.ts")?.style).toBe("accent.secondary");
    expect(spans.some((x) => x.text.includes("@x.com") && x.style === "accent.secondary")).toBe(
      false,
    );
  });

  it("'!' on an empty prompt enters shell mode: warning symbol, own placeholder, '!' on submit", () => {
    const s = createComposerState();
    send(s, ch("!"));
    expect(s.buffer).toBe("");
    expect(s.shellMode).toBe(true);
    const rows = composerComponent.render(s, ctx());
    expect(linesToString(rows)).toContain("Run a shell command");
    const symbol = rows.flat().find((x) => x.text === "! ");
    expect(symbol?.style).toBe("warning");
    typeText(s, "ls -la");
    expect(send(s, key("enter"))).toBe("!ls -la");
    expect(s.shellMode).toBe(false);
    for (const r of rows) expect(lineWidth(r)).toBe(lineWidth(rows[0] ?? []));
  });

  it("Backspace on an empty shell prompt leaves shell mode; recalled '!' history re-enters it", () => {
    const s = createComposerState();
    send(s, ch("!"));
    send(s, key("backspace"));
    expect(s.shellMode).toBe(false);
    s.history = ["!git status"];
    send(s, key("up"));
    expect(s.shellMode).toBe(true);
    expect(s.buffer).toBe("git status");
  });

  it("'!' in the middle of text is a normal character", () => {
    const s = createComposerState();
    typeText(s, "hi!");
    expect(s.buffer).toBe("hi!");
    expect(s.shellMode).toBeFalsy();
  });
});

describe("reverse history search (UX2-I06)", () => {
  const withHistory = (): ComposerState => {
    const s = createComposerState();
    s.history = [
      "fix the login bug",
      "add tests",
      "explain\nmulti line prompt",
      "fix typo in readme",
    ];
    return s;
  };

  it("finds the newest match, Ctrl+R goes older, Enter accepts without submitting", () => {
    const s = withHistory();
    typeText(s, "draft");
    send(s, ctrl("r"));
    typeText(s, "fix");
    expect(s.buffer).toBe("fix typo in readme");
    send(s, ctrl("r"));
    expect(s.buffer).toBe("fix the login bug");
    expect(send(s, key("enter"))).toBeNull();
    expect(s.search).toBeUndefined();
    expect(s.buffer).toBe("fix the login bug");
    // Down returns to what was being typed.
    for (let i = 0; i < 4; i++) send(s, key("down"));
    expect(s.buffer).toBe("draft");
  });

  it("Esc cancels and restores the draft", () => {
    const s = withHistory();
    typeText(s, "draft");
    send(s, ctrl("r"));
    typeText(s, "tests");
    expect(s.buffer).toBe("add tests");
    send(s, key("escape"));
    expect(s.search).toBeUndefined();
    expect(s.buffer).toBe("draft");
  });

  it("keeps multi-line entries whole and shows 'no match' without losing the draft", () => {
    const s = withHistory();
    send(s, ctrl("r"));
    typeText(s, "multi");
    expect(s.buffer).toBe("explain\nmulti line prompt");
    typeText(s, "zzz");
    expect(s.search?.match).toBe(-1);
    expect(linesToString([historySearchLine(s, ctx()) ?? []])).toContain("no match");
    send(s, key("backspace"));
    send(s, key("backspace"));
    send(s, key("backspace"));
    expect(s.buffer).toBe("explain\nmulti line prompt");
  });

  it("an arrow key accepts the match and then moves", () => {
    const s = withHistory();
    send(s, ctrl("r"));
    typeText(s, "tests");
    send(s, key("home"));
    expect(s.search).toBeUndefined();
    expect(s.buffer).toBe("add tests");
    expect(s.cursor).toBe(0);
  });

  it("the search row shows the query and the keys", () => {
    const s = withHistory();
    send(s, ctrl("r"));
    typeText(s, "fix");
    const text = linesToString([historySearchLine(s, ctx(80)) ?? []]);
    expect(text).toContain("search: fix");
    expect(text).toContain("Ctrl+R older");
    expect(historySearchLine(createComposerState(), ctx())).toBeUndefined();
  });

  it("findHistoryMatch is case-insensitive and walks back", () => {
    const h = ["Alpha", "beta", "alphabet"];
    expect(findHistoryMatch(h, "ALPHA", 2)).toBe(2);
    expect(findHistoryMatch(h, "alpha", 1)).toBe(0);
    expect(findHistoryMatch(h, "nope", 2)).toBe(-1);
  });
});

describe("paste chip wrapping (UX2-I02)", () => {
  it("a chip wraps whole to the next row instead of splitting in the middle", () => {
    const s = createComposerState();
    typeText(s, `${"a".repeat(38)} and more`);
    send(s, { type: "paste", text: lines(52) });
    const chip = "[Pasted text #1 · 52 lines]";
    const rows = composerComponent.render(s, ctx(60)).map((r) => r.map((x) => x.text).join(""));
    expect(rows.some((r) => r.includes(chip))).toBe(true);
    // The chip is the start of a row, not cut by the right border.
    expect(rows.filter((r) => r.includes("[Pasted") || r.includes("lines]")).length).toBe(1);
  });

  it("a chip right after text without a space still moves down whole", () => {
    const s = createComposerState();
    typeText(s, "z".repeat(45));
    send(s, { type: "paste", text: lines(8) });
    const rows = composerComponent.render(s, ctx(60)).map((r) => r.map((x) => x.text).join(""));
    expect(rows.filter((r) => r.includes("[Pasted") || r.includes("lines]")).length).toBe(1);
  });
});

describe("a multi-line paste without bracketed paste (UX2-I02)", () => {
  it("the decoder turns a burst of lines into one paste event, so Enter inside it never submits", async () => {
    const { InputDecoder } = await import("../src/renderer/input.js");
    const dec = new InputDecoder({});
    const events = dec.feed("first line\rsecond line\rthird line");
    expect(events).toEqual([{ type: "paste", text: "first line\rsecond line\rthird line" }]);
    const s = createComposerState();
    for (const e of events) send(s, e);
    expect(s.buffer).toBe("first line\nsecond line\nthird line");
    dec.dispose();
  });
});
