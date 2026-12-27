import type { InputEvent, Line } from "../renderer/interface.js";
import { wrapPreserved } from "./markdown.js";
import type { RenderCtx } from "./types.js";
import {
  boxRow,
  boxWidthFor,
  getGraphemes,
  getPreviousGraphemeOffset,
  graphemeWidth,
  stringWidth,
  truncateLine,
  truncateMiddle,
} from "./utils.js";

export interface QuestionOption {
  label: string;
  description?: string | undefined;
}

/** What the person is being asked: one question, 2-4 options and, by default, a free-text "Other". */
export interface QuestionState {
  question: string;
  options: QuestionOption[];
  multiSelect: boolean;
  allowOther: boolean;
  /** The highlighted row: 0..options.length-1 are options, options.length is "Other". */
  selected: number;
  /** Multi-select: which options are ticked. */
  checked: boolean[];
  /** The text of the "Other" answer (kept while the field is closed, so it can be ticked again). */
  otherText: string;
  /** The "Other" field is open and takes typing. */
  typing: boolean;
  /** Multi-select: "Other" counts as ticked (its text is part of the answer). */
  otherChecked: boolean;
  /** Plain output: the line being typed (numbers and text, sent on Enter). */
  plainLine?: string | undefined;
}

export type QuestionResult = { type: "answer"; answers: string[] } | { type: "skip" };

export function createQuestionState(input: {
  question: string;
  options: QuestionOption[];
  multiSelect?: boolean | undefined;
  allowOther?: boolean | undefined;
}): QuestionState {
  return {
    question: input.question,
    options: input.options,
    multiSelect: input.multiSelect === true,
    allowOther: input.allowOther !== false,
    selected: 0,
    checked: input.options.map(() => false),
    otherText: "",
    typing: false,
    otherChecked: false,
  };
}

/** Number of selectable rows: the options plus "Other" when it is allowed. */
function rowCount(state: QuestionState): number {
  return state.options.length + (state.allowOther ? 1 : 0);
}

const isOtherRow = (state: QuestionState, row: number): boolean =>
  state.allowOther && row === state.options.length;

/** The answers the current ticks stand for (multi-select) or just the one picked row. */
function collect(state: QuestionState): string[] {
  const out: string[] = [];
  state.options.forEach((o, i) => {
    if (state.checked[i]) out.push(o.label);
  });
  if (state.otherChecked && state.otherText.trim()) out.push(state.otherText.trim());
  return out;
}

/**
 * Keys of the question card. Returns the answer or a skip when the person is
 * done, null while still choosing. Mutates `state` (cursor, ticks, typed text).
 *
 * List: Up/Down move, digits pick (single) or tick (multi), Enter takes the
 * highlighted row (multi: submits the ticks), Space ticks (multi), Esc skips.
 * "Other" field: typing, Backspace, Enter sends (multi: ticks it), Esc closes it.
 * Plain output: a line of text is typed and sent with Enter ("2" or free text).
 */
export function handleQuestionInput(
  ev: InputEvent,
  state: QuestionState,
  opts: { plain?: boolean | undefined } = {},
): QuestionResult | null {
  if (ev.type === "paste") {
    const text = ev.text.replace(/\s*\n\s*/g, " ");
    if (opts.plain) state.plainLine = (state.plainLine ?? "") + text;
    else if (state.typing) state.otherText += text;
    return null;
  }
  if (ev.type !== "key" || ev.kind === "release") return null;
  if (ev.ctrl || ev.meta) return null;

  if (opts.plain) return handlePlain(ev, state);

  if (state.typing) {
    if (ev.key === "escape") {
      state.typing = false;
      return null;
    }
    if (ev.key === "enter") {
      const text = state.otherText.trim();
      if (!text) return null;
      if (state.multiSelect) {
        state.otherChecked = true;
        state.typing = false;
        return null;
      }
      return { type: "answer", answers: [text] };
    }
    if (ev.key === "backspace") {
      state.otherText = state.otherText.slice(
        0,
        getPreviousGraphemeOffset(state.otherText, state.otherText.length),
      );
      return null;
    }
    if (ev.key === "char" && ev.text && !ev.alt) state.otherText += ev.text;
    return null;
  }

  const rows = rowCount(state);
  // No rows at all (no options, no "Other"): only Esc does anything.
  if (rows === 0) return ev.key === "escape" ? { type: "skip" } : null;
  switch (ev.key) {
    case "escape":
      return { type: "skip" };
    case "up":
      state.selected = (state.selected - 1 + rows) % rows;
      return null;
    case "down":
    case "tab":
      state.selected = (state.selected + 1) % rows;
      return null;
    case "enter": {
      if (state.multiSelect) {
        const picked = collect(state);
        if (picked.length > 0) return { type: "answer", answers: picked };
        // Nothing ticked: Enter takes the highlighted row, as in a single choice.
        if (isOtherRow(state, state.selected)) {
          state.typing = true;
          return null;
        }
        const only = state.options[state.selected];
        return only ? { type: "answer", answers: [only.label] } : null;
      }
      if (isOtherRow(state, state.selected)) {
        state.typing = true;
        return null;
      }
      const option = state.options[state.selected];
      return option ? { type: "answer", answers: [option.label] } : null;
    }
    case "char": {
      const t = ev.text;
      if (!t || ev.alt) return null;
      if (t === " " && state.multiSelect) {
        toggle(state, state.selected);
        return null;
      }
      if (/^[1-9]$/.test(t)) {
        const row = Number(t) - 1;
        if (row >= rows) return null;
        state.selected = row;
        if (state.multiSelect) {
          toggle(state, row);
          return null;
        }
        if (isOtherRow(state, row)) {
          state.typing = true;
          return null;
        }
        const option = state.options[row];
        return option ? { type: "answer", answers: [option.label] } : null;
      }
      return null;
    }
    default:
      return null;
  }
}

/** Multi-select: ticks or unticks a row ("Other" opens its field to be filled first). */
function toggle(state: QuestionState, row: number): void {
  if (isOtherRow(state, row)) {
    if (state.otherChecked) state.otherChecked = false;
    else state.typing = true;
    return;
  }
  state.checked[row] = !state.checked[row];
}

function handlePlain(
  ev: Extract<InputEvent, { type: "key" }>,
  state: QuestionState,
): QuestionResult | null {
  const line = state.plainLine ?? "";
  if (ev.key === "backspace") {
    state.plainLine = line.slice(0, getPreviousGraphemeOffset(line, line.length));
    return null;
  }
  if (ev.key === "escape") return { type: "skip" };
  if (ev.key === "char" && ev.text && !ev.alt) {
    state.plainLine = line + ev.text;
    return null;
  }
  if (ev.key !== "enter") return null;
  const text = line.trim();
  state.plainLine = "";
  if (!text) return null;
  if (/^(skip|s)$/i.test(text)) return { type: "skip" };
  // "2" or "1,3" pick options; "n" is the Other row; anything else is the person's own answer.
  const numbers = text.split(/[\s,]+/).filter(Boolean);
  if (numbers.every((n) => /^\d+$/.test(n))) {
    const picked: string[] = [];
    for (const n of numbers) {
      const i = Number(n) - 1;
      const option = state.options[i];
      if (option) picked.push(option.label);
    }
    if (picked.length > 0) {
      return { type: "answer", answers: state.multiSelect ? picked : [picked[0] as string] };
    }
    return null;
  }
  return state.allowOther ? { type: "answer", answers: [text] } : null;
}

/** Hint line under the options. */
function hintFor(state: QuestionState): string {
  if (state.typing) return state.multiSelect ? "Enter tick · Esc back" : "Enter send · Esc back";
  if (state.multiSelect) return "↑↓ move · Space tick · Enter submit · Esc skip";
  return "↑↓ move · 1-9 or Enter choose · Esc skip";
}

interface Built {
  lines: Line[];
  /** Cursor inside the card (row, col from the card's top-left) while the Other field is open. */
  cursor: { row: number; col: number } | null;
}

function build(state: QuestionState, ctx: RenderCtx): Built {
  const ascii = ctx.caps.unicode === "ascii";
  const boxWidth = boxWidthFor(ctx.width);
  const inner = Math.max(10, boxWidth - 4);
  const [tl, tr, bl, br] = ascii ? ["+", "+", "+", "+"] : ["╭", "╮", "╰", "╯"];
  const h = ascii ? "-" : "─";
  const v = ascii ? "|" : "│";
  const row = (content: Line): Line => boxRow(content, inner, v);
  let cursor: Built["cursor"] = null;

  const title = "Question";
  const fill = Math.max(0, boxWidth - 5 - stringWidth(title));
  const lines: Line[] = [
    [
      { text: `${tl}${h} `, style: "border" },
      { text: title, style: "tool.name" },
      { text: ` ${h.repeat(fill)}${tr}`, style: "border" },
    ],
  ];

  // wrapPreserved takes one logical line: a multi-line question is wrapped line by line.
  for (const l of state.question.split(/\r\n|\r|\n/)) {
    for (const r of wrapPreserved(l, inner, "text")) lines.push(row(r));
  }
  lines.push(row([]));

  const pointer = ascii ? ">" : "❯";
  const rows = rowCount(state);
  const mark = (on: boolean): string => (ascii ? (on ? "[x] " : "[ ] ") : on ? "[✓] " : "[ ] ");
  for (let i = 0; i < rows; i++) {
    const isSelected = i === state.selected;
    const lead = `${isSelected ? pointer : " "} ${i + 1}. `;
    const style = isSelected ? "accent" : "text";
    const other = isOtherRow(state, i);
    const tick = state.multiSelect
      ? mark(other ? state.otherChecked : state.checked[i] === true)
      : "";
    if (other) {
      const prefix = `${lead}${tick}Other: `;
      if (state.typing) {
        const room = Math.max(1, inner - stringWidth(prefix));
        // Keep the end of long text in view: that is where the cursor is. Whole
        // graphemes are dropped from the front, so an emoji is never cut in half.
        let shown = state.otherText;
        if (stringWidth(shown) > room - 1) {
          const graphemes = getGraphemes(shown);
          let used = 0;
          let from = graphemes.length;
          while (from > 0) {
            const w = graphemeWidth(graphemes[from - 1] ?? "");
            if (used + w > room - 1) break;
            used += w;
            from--;
          }
          shown = graphemes.slice(from).join("");
        }
        lines.push(
          row([
            { text: prefix, style },
            { text: shown, style: "prompt.text" },
          ]),
        );
        cursor = { row: lines.length - 1, col: 2 + stringWidth(prefix) + stringWidth(shown) };
      } else if (state.otherText.trim()) {
        lines.push(
          row([
            { text: prefix, style },
            {
              text: truncateMiddle(
                state.otherText.trim(),
                Math.max(4, inner - stringWidth(prefix)),
              ),
              style: "text",
            },
          ]),
        );
      } else {
        lines.push(
          row([{ text: `${prefix}type your answer`, style: isSelected ? "accent" : "text.muted" }]),
        );
      }
      continue;
    }
    const option = state.options[i];
    if (!option) continue;
    const head: Line = [{ text: `${lead}${tick}${option.label}`, style }];
    const used = stringWidth(`${lead}${tick}${option.label}`);
    if (option.description && used + 3 < inner) {
      head.push({ text: `  ${option.description}`, style: "text.subtle" });
    }
    lines.push(row(truncateLine(head, inner)));
  }

  lines.push(row([]));
  lines.push(row([{ text: hintFor(state), style: "text.subtle" }]));
  lines.push([{ text: `${bl}${h.repeat(Math.max(0, boxWidth - 2))}${br}`, style: "border" }]);
  return { lines, cursor };
}

/** Plain output: the question and numbered lines, nothing boxed or redrawn. */
function renderPlain(state: QuestionState): Line[] {
  const out: Line[] = [[{ text: `Question: ${state.question}`, style: "text" }]];
  state.options.forEach((o, i) => {
    const d = o.description ? ` - ${o.description}` : "";
    out.push([{ text: `  ${i + 1}. ${o.label}${d}`, style: "text" }]);
  });
  const last = state.allowOther ? "or type your own answer" : "";
  const multi = state.multiSelect ? "Enter numbers separated by commas" : "Enter a number";
  out.push([{ text: `${multi}${last ? `, ${last}` : ""} (s to skip):`, style: "text.subtle" }]);
  return out;
}

export const questionCardComponent = {
  id: "question-card",
  render(state: QuestionState, ctx: RenderCtx, opts: { plain?: boolean | undefined } = {}): Line[] {
    return opts.plain ? renderPlain(state) : build(state, ctx).lines;
  },
  /** Where the terminal cursor goes while the "Other" field is open (relative to the card), else null. */
  cursor(state: QuestionState, ctx: RenderCtx): { row: number; col: number } | null {
    return build(state, ctx).cursor;
  },
  handleInput: handleQuestionInput,
};
