import type { InteractiveApp } from "../../src/interactive/app.js";

const key = (k: string, extra: Record<string, unknown> = {}) =>
  ({
    type: "key",
    key: k,
    ctrl: false,
    alt: false,
    shift: false,
    meta: false,
    kind: "press",
    ...extra,
  }) as never;

export const press = (app: InteractiveApp, k: string): void => app.handleInput(key(k));

export const ctrlC = (app: InteractiveApp): void =>
  app.handleInput(key("char", { text: "c", ctrl: true }));

export function typeText(app: InteractiveApp, text: string): void {
  for (const ch of text) app.handleInput(key("char", { text: ch }));
}

export async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** Waits for a selector whose title contains `title`. */
export const waitSelector = (app: InteractiveApp, title: string) =>
  until(() => Boolean(app.getState()?.selector?.title.includes(title)));

/** Waits for the input modal whose title contains `title`. */
export const waitModal = (app: InteractiveApp, title: string) =>
  until(() => Boolean(app.getState()?.inputModal?.title.includes(title)));

/** Moves to the item with this id in the open selector and presses Enter. */
export function choose(app: InteractiveApp, id: string): void {
  const sel = app.getState().selector;
  const idx = sel?.items.findIndex((i) => i.id === id) ?? -1;
  if (idx < 0) throw new Error(`no item '${id}' in "${sel?.title}"`);
  for (let i = 0; i < idx; i++) press(app, "down");
  press(app, "enter");
}

/** The ids offered by the open selector. */
export const offered = (app: InteractiveApp): string[] =>
  (app.getState().selector?.items ?? []).map((i) => String(i.id));

/** Text of all scrollback lines so far. */
export const scrollback = (app: InteractiveApp): string =>
  app
    .getState()
    .committedLines.map((l) => l.map((s) => s.text).join(""))
    .join("\n");
