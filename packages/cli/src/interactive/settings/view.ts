import {
  fuzzyScore,
  type InputEvent,
  type Line,
  lineWidth,
  stringWidth,
  swatchSpans,
  swatchWidth,
  truncateLine,
  truncateMiddle,
  withBg,
} from "@rylow/tui";
import {
  allOptions,
  type Choice,
  displayValue,
  type KeyState,
  optionsOf,
  SECTIONS,
  type SectionId,
  type SettingOption,
  type SettingsEnv,
} from "./registry.js";
import type { SettingsScope, SettingsService } from "./service.js";

/** Below this many columns the sections and the options share one list (drill in and out). */
export const NARROW_COLUMNS = 70;

type Focus = "sections" | "options" | "choice" | "detail";

interface ChoiceState {
  title: string;
  items: Choice[];
  index: number;
  /** The value in use now; marked with a dot. */
  current?: unknown;
  /** Called for each item the cursor reaches (theme preview). */
  onMove?: ((item: Choice) => void) | undefined;
  onPick: (item: Choice) => Promise<void> | void;
  onCancel?: (() => void) | undefined;
}

export interface ViewDeps {
  service: SettingsService;
  /** Asks for one line of text; null when cancelled. */
  readText: (title: string, placeholder?: string) => Promise<string | null>;
  /** Runs a slash command; the first line of its message comes back. */
  runCommand: (input: string) => Promise<string | undefined>;
  /** Opens a file in $EDITOR. Returns a note when it could not. */
  openFile: (file: string) => Promise<string | undefined>;
  /** Where every provider's key comes from (never the key itself). */
  keyStatuses: () => Promise<Map<string, KeyState>>;
  /** The voice rows that do more than change a value (Deepgram key, models). */
  voice?:
    | {
        /** One line typed with the characters hidden; null when cancelled. */
        readSecret: (title: string) => Promise<string | null>;
        saveKey: (key: string) => Promise<void>;
        removeKey: () => Promise<void>;
        download: () => Promise<string>;
        removeModels: () => Promise<string>;
      }
    | undefined;
  /** The view was closed (Esc on the section list). */
  onClose: () => void;
  /** Redraw. */
  invalidate: () => void;
}

/** Options matching the typed words, best first. Every word must match somewhere. */
export function matchOptions(query: string, env: SettingsEnv): SettingOption[] {
  const q = query.trim();
  if (!q) return [];
  const sectionName = (id: SectionId) => SECTIONS.find((s) => s.id === id)?.label ?? "";
  return allOptions(env)
    .map((o, index) => ({
      o,
      index,
      score: fuzzyScore(
        q,
        `${o.label} ${o.keywords ?? ""} ${o.key ?? ""} ${sectionName(o.section)} ${o.hint}`,
      ),
    }))
    .filter((r): r is { o: SettingOption; index: number; score: number } => r.score !== undefined)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((r) => r.o);
}

/**
 * The settings screen: sections on the left, options on the right. It owns no terminal; the app
 * asks it for lines and hands it keys.
 */
export class SettingsView {
  focus: Focus = "sections";
  section = 0;
  index = 0;
  scope: SettingsScope = "user";
  query = "";
  searching = false;
  message: { text: string; kind: "ok" | "error" } | undefined;
  private choice: ChoiceState | undefined;
  private detail: { title: string; lines: string[] } | undefined;
  private keyStatus = new Map<string, KeyState>();
  private busy = false;
  private top = 0;
  private closed = false;

  constructor(private readonly deps: ViewDeps) {
    void this.refreshKeys();
  }

  private get env(): SettingsEnv {
    return this.deps.service.env(this.keyStatus);
  }

  private get sectionId(): SectionId {
    return SECTIONS[this.section]?.id ?? "model";
  }

  /** The rows of the right pane: the section's options, or the search results. */
  options(): SettingOption[] {
    return this.query ? matchOptions(this.query, this.env) : optionsOf(this.sectionId, this.env);
  }

  selected(): SettingOption | undefined {
    return this.options()[this.index];
  }

  private async refreshKeys(): Promise<void> {
    try {
      this.keyStatus = await this.deps.keyStatuses();
    } catch {
      // Without status every provider reads "not set"; nothing else depends on it.
    }
    this.deps.invalidate();
  }

  /** Jumps to the first option matching `query` (/settings <query>). Returns false when none does. */
  jumpTo(query: string): boolean {
    const hit = matchOptions(query, this.env)[0];
    if (!hit) {
      this.message = { text: `Nothing matches '${query}'.`, kind: "error" };
      return false;
    }
    const at = SECTIONS.findIndex((s) => s.id === hit.section);
    this.section = Math.max(0, at);
    this.index = Math.max(
      0,
      optionsOf(hit.section, this.env).findIndex((o) => o.id === hit.id),
    );
    this.focus = "options";
    return true;
  }

  // -------------------------------------------------------------------------------------------
  // Input

  handleInput(ev: InputEvent): void {
    if (ev.type !== "key" || ev.kind === "release" || this.busy || this.closed) return;
    this.message = undefined;
    this.onKey(ev);
    if (!this.closed) this.deps.invalidate();
  }

  private onKey(ev: Extract<InputEvent, { type: "key" }>): void {
    // Tab flips between all folders and this folder, wherever you are.
    if (ev.key === "tab" && !ev.shift && !ev.ctrl && !ev.alt && this.focus !== "choice") {
      this.scope = this.scope === "user" ? "project" : "user";
      return;
    }

    if (this.focus === "choice") {
      this.choiceKey(ev);
      return;
    }
    if (this.focus === "detail") {
      if (ev.key === "escape" || ev.key === "left" || ev.key === "enter") {
        this.focus = "options";
        this.detail = undefined;
      }
      return;
    }

    if (this.searching) {
      this.searchKey(ev);
      return;
    }

    const text = ev.key === "char" && !ev.ctrl && !ev.alt ? ev.text : undefined;
    if (text === "/") {
      this.searching = true;
      this.query = "";
      this.focus = "options";
      this.index = 0;
      return;
    }

    if (this.focus === "sections") {
      const before = this.section;
      if (ev.key === "up") this.section = (this.section + SECTIONS.length - 1) % SECTIONS.length;
      else if (ev.key === "down") this.section = (this.section + 1) % SECTIONS.length;
      else if (ev.key === "home") this.section = 0;
      else if (ev.key === "end") this.section = SECTIONS.length - 1;
      else if (ev.key === "right" || ev.key === "enter") this.focus = "options";
      else if (ev.key === "escape") {
        this.close();
        return;
      }
      if (this.section !== before || this.focus === "options") {
        this.index = 0;
        this.top = 0;
      }
      // Provider key status is looked up when the Keys section comes into view.
      if (this.sectionId === "keys" && (this.section !== before || this.focus === "options")) {
        void this.refreshKeys();
      }
      return;
    }

    // options
    const list = this.options();
    if (ev.key === "up") {
      this.index = list.length ? (this.index + list.length - 1) % list.length : 0;
    } else if (ev.key === "down") {
      this.index = list.length ? (this.index + 1) % list.length : 0;
    } else if (ev.key === "home") this.index = 0;
    else if (ev.key === "end") this.index = Math.max(0, list.length - 1);
    else if (ev.key === "pageup") this.index = Math.max(0, this.index - 5);
    else if (ev.key === "pagedown") {
      this.index = Math.min(Math.max(0, list.length - 1), this.index + 5);
    } else if (ev.key === "left" || ev.key === "escape") this.focus = "sections";
    else if (ev.key === "enter" || ev.key === "right" || text === " ") {
      const opt = this.selected();
      // Right on a switch does nothing: only Enter and Space flip it.
      if (opt && !(ev.key === "right" && opt.kind === "bool")) void this.activate(opt);
    }
  }

  private searchKey(ev: Extract<InputEvent, { type: "key" }>): void {
    const list = this.options();
    if (ev.key === "escape") {
      this.searching = false;
      this.query = "";
      this.index = 0;
      this.focus = "sections";
    } else if (ev.key === "up")
      this.index = list.length ? (this.index + list.length - 1) % list.length : 0;
    else if (ev.key === "down") this.index = list.length ? (this.index + 1) % list.length : 0;
    else if (ev.key === "enter") {
      const opt = this.selected();
      if (opt) void this.activate(opt);
    } else if (ev.key === "backspace") {
      if (this.query) this.query = Array.from(this.query).slice(0, -1).join("");
      else this.searching = false;
      this.index = 0;
    } else if (ev.key === "char" && !ev.ctrl && !ev.alt && ev.text) {
      this.query += ev.text;
      this.index = 0;
    }
  }

  private choiceKey(ev: Extract<InputEvent, { type: "key" }>): void {
    const c = this.choice;
    if (!c) {
      this.focus = "options";
      return;
    }
    const move = (to: number) => {
      c.index = (to + c.items.length) % c.items.length;
      const item = c.items[c.index];
      if (item) c.onMove?.(item);
    };
    if (ev.key === "up") move(c.index - 1);
    else if (ev.key === "down") move(c.index + 1);
    else if (ev.key === "home") move(0);
    else if (ev.key === "end") move(c.items.length - 1);
    else if (ev.key === "escape" || ev.key === "left") this.cancelChoice();
    else if (ev.key === "enter" || (ev.key === "char" && ev.text === " ")) {
      const item = c.items[c.index];
      this.choice = undefined;
      this.focus = "options";
      if (item) void this.run(() => Promise.resolve(c.onPick(item)));
    }
  }

  private cancelChoice(): void {
    this.choice?.onCancel?.();
    this.choice = undefined;
    this.focus = "options";
  }

  private close(): void {
    this.closed = true;
    this.deps.onClose();
  }

  get isClosed(): boolean {
    return this.closed;
  }

  /** True while a save or a command is running; keys are ignored until it ends. */
  get isBusy(): boolean {
    return this.busy;
  }

  // -------------------------------------------------------------------------------------------
  // Actions

  private async run(fn: () => Promise<void>): Promise<void> {
    this.busy = true;
    try {
      await fn();
    } catch (err) {
      this.message = { text: oneLine((err as Error).message), kind: "error" };
    } finally {
      this.busy = false;
      this.deps.invalidate();
    }
  }

  private async activate(opt: SettingOption): Promise<void> {
    if (opt.disabled) {
      this.message = { text: opt.disabled, kind: "ok" };
      this.deps.invalidate();
      return;
    }
    switch (opt.kind) {
      case "bool":
        return this.run(async () => {
          const now = displayValue(opt, this.env) === "On";
          await this.save(opt, !now);
        });
      case "enum":
        return this.openChoice(opt);
      case "number":
      case "text":
      case "color":
        return this.run(async () => {
          const shown = displayValue(opt, this.env);
          const placeholder =
            opt.placeholder ?? (shown === "none" || shown === "theme" ? undefined : shown);
          const typed = await this.deps.readText(opt.label, placeholder);
          if (typed === null) return;
          await this.save(opt, opt.kind === "number" ? typed : typed.trim());
        });
      case "info":
        if (opt.detail) {
          this.detail = { title: opt.label, lines: opt.detail(this.env) };
          this.focus = "detail";
          this.deps.invalidate();
        }
        return;
      case "action":
        return this.run(() => this.action(opt));
    }
  }

  private async save(opt: SettingOption, value: unknown): Promise<void> {
    if (!opt.key) return;
    const res = await this.deps.service.apply([{ key: opt.key, value }], this.scope, "user");
    this.message = { text: oneLine(res.message), kind: res.ok ? "ok" : "error" };
  }

  private openChoice(opt: SettingOption): void {
    const env = this.env;
    const items = typeof opt.choices === "function" ? opt.choices(env) : (opt.choices ?? []);
    if (items.length === 0) {
      this.message = { text: "Nothing to choose here.", kind: "error" };
      this.deps.invalidate();
      return;
    }
    const raw = opt.read ? opt.read(env) : opt.key ? readKey(env, opt.key) : undefined;
    const at = Math.max(
      0,
      items.findIndex((c) => c.value === raw),
    );
    const original = items[at];
    this.choice = {
      title: opt.label,
      items,
      index: at,
      current: items.some((c) => c.value === raw) ? raw : undefined,
      onMove: opt.preview
        ? (item) => {
            void this.preview(opt, item.value);
          }
        : undefined,
      onCancel: opt.preview && original ? () => void this.preview(opt, original.value) : undefined,
      onPick: (item) => this.save(opt, item.value),
    };
    this.focus = "choice";
    this.deps.invalidate();
  }

  /** Shows an option's value while the choice list moves over it; a hook that fails changes nothing. */
  private async preview(opt: SettingOption, value: unknown): Promise<void> {
    try {
      await opt.live?.(this.deps.service.host, value);
    } catch {
      // A preview is only a look: the value is applied (and its error shown) when picked.
    }
    this.deps.invalidate();
  }

  private async action(opt: SettingOption): Promise<void> {
    const act = opt.action ?? "";
    if (act === "model") {
      const note = await this.deps.runCommand("/model");
      if (note) this.message = { text: note, kind: "ok" };
      return;
    }
    if (act === "edit-user-file" || act === "edit-project-file") {
      const file = act === "edit-user-file" ? this.env.userFile : this.env.projectFile;
      const note = await this.deps.openFile(file);
      this.message = {
        text: note ?? "Back from your editor. Restart to load file changes.",
        kind: note ? "error" : "ok",
      };
      return;
    }
    if (act === "reset") {
      this.choice = {
        title: "Reset which section?",
        items: SECTIONS.filter((s) =>
          optionsOf(s.id, this.env).some(
            (o) => o.key && o.resettable !== false && o.kind !== "action" && o.kind !== "info",
          ),
        ).map((s) => ({ value: s.id, label: s.label })),
        index: 0,
        onPick: (item) => this.confirmReset(String(item.value) as SectionId),
      };
      this.focus = "choice";
      return;
    }
    if (act === "voice:key" && this.deps.voice) {
      const voice = this.deps.voice;
      const state = this.keyStatus.get("voice-deepgram") ?? "not set";
      const items: Choice[] = [
        { value: "connect", label: state === "connected" ? "Replace key" : "Connect" },
      ];
      if (state === "connected") items.push({ value: "remove", label: "Remove saved key" });
      this.choice = {
        title: opt.label,
        items,
        index: 0,
        onPick: async (item) => {
          if (item.value === "remove") {
            await voice.removeKey();
            this.message = { text: "Deepgram key removed.", kind: "ok" };
          } else {
            const key = await voice.readSecret("Deepgram key (hidden)");
            if (key?.trim()) {
              await voice.saveKey(key.trim());
              this.message = { text: "Deepgram key saved.", kind: "ok" };
            }
          }
          await this.refreshKeys();
        },
      };
      this.focus = "choice";
      return;
    }
    if (act === "voice:models" && this.deps.voice) {
      const voice = this.deps.voice;
      this.choice = {
        title: opt.label,
        items: [
          { value: "download", label: "Download now", hint: "Runtime and models, once" },
          { value: "remove", label: "Remove downloaded models", hint: "Frees the disk space" },
        ],
        index: 0,
        onPick: async (item) => {
          const note =
            item.value === "remove" ? await voice.removeModels() : await voice.download();
          this.message = { text: oneLine(note), kind: "ok" };
        },
      };
      this.focus = "choice";
      return;
    }
    if (act.startsWith("key:")) {
      const id = act.slice(4);
      const state = this.keyStatus.get(id) ?? "not set";
      const items: Choice[] = [
        { value: "connect", label: state === "connected" ? "Replace key" : "Connect" },
      ];
      if (state === "connected") items.push({ value: "remove", label: "Remove saved key" });
      this.choice = {
        title: opt.label,
        items,
        index: 0,
        onPick: async (item) => {
          const note = await this.deps.runCommand(
            item.value === "remove" ? `/logout ${id}` : `/connect ${id}`,
          );
          await this.refreshKeys();
          if (note) this.message = { text: note, kind: "ok" };
        },
      };
      this.focus = "choice";
    }
  }

  private confirmReset(section: SectionId): void {
    const name = SECTIONS.find((s) => s.id === section)?.label ?? section;
    const where = this.scope === "project" ? "this folder" : "all folders";
    this.choice = {
      title: `Reset ${name} for ${where}?`,
      items: [
        { value: "no", label: "No, keep my settings" },
        { value: "yes", label: `Yes, reset ${name}` },
      ],
      index: 0,
      onPick: async (item) => {
        if (item.value !== "yes") return;
        const res = await this.deps.service.reset(section, this.scope);
        this.message = { text: oneLine(res.message), kind: res.ok ? "ok" : "error" };
      },
    };
    this.focus = "choice";
  }

  // -------------------------------------------------------------------------------------------
  // Drawing

  /** The rows of the screen (exactly `height` of them) and the cursor when a field is being typed. */
  render(
    width: number,
    height: number,
  ): { lines: Line[]; cursor: { row: number; col: number } | null } {
    const w = Math.max(20, width - 1);
    const h = Math.max(6, height);
    const narrow = w + 1 < NARROW_COLUMNS;
    const env = this.env;
    const out: Line[] = [];
    let cursor: { row: number; col: number } | null = null;

    // Title row: name on the left, the scope toggle on the right.
    const toggle = `${this.scope === "project" ? "[x]" : "[ ]"} ${narrow ? "This folder" : "This folder only"}`;
    const title: Line = [{ text: " Settings", style: "accent" }];
    if (this.searching) {
      title.push({ text: "  /", style: "text.subtle" }, { text: this.query, style: "text" });
      cursor = { row: 0, col: lineWidth(title) };
    } else if (this.focus !== "sections" && narrow) {
      title.push({ text: `  ${SECTIONS[this.section]?.label ?? ""}`, style: "text.subtle" });
    }
    out.push(
      spread(
        title,
        [
          { text: toggle, style: this.scope === "project" ? "accent" : "text.subtle" },
          { text: " " },
        ],
        w,
      ),
    );
    out.push([{ text: "─".repeat(w), style: "border" }]);

    // Rows below the body: warning (one section only), hint or message, keys.
    const sel = this.focus === "options" || this.focus === "choice" ? this.selected() : undefined;
    const warnRow = sel?.warn ? sel.warn : undefined;
    const reserved = 2 + (h >= 22 ? 1 : 0);
    const bodyRows = Math.max(2, h - out.length - reserved);

    const body =
      this.focus === "detail" && this.detail
        ? this.detailBody(w, bodyRows)
        : narrow
          ? this.narrowBody(env, w, bodyRows)
          : this.wideBody(env, w, bodyRows);
    for (const l of body) out.push(l);
    while (out.length < h - reserved) out.push([]);

    if (h >= 22) out.push([]);
    out.push(this.hintRow(sel, warnRow, w));
    out.push(this.footer(narrow, w));
    return { lines: out.slice(0, h), cursor };
  }

  private hintRow(sel: SettingOption | undefined, warn: string | undefined, w: number): Line {
    if (this.message) {
      return truncateLine(
        [
          {
            text: ` ${this.message.kind === "error" ? "✗ " : "✓ "}${this.message.text}`,
            style: this.message.kind === "error" ? "error" : "success",
          },
        ],
        w,
      );
    }
    if (warn) return truncateLine([{ text: ` ⚠ ${warn}`, style: "warning" }], w);
    if (this.focus === "sections") {
      return truncateLine(
        [{ text: ` ${SECTIONS[this.section]?.hint ?? ""}`, style: "text.subtle" }],
        w,
      );
    }
    if (this.searching && !sel) {
      return [
        {
          text: this.query ? " No setting matches." : " Type to search every setting.",
          style: "text.subtle",
        },
      ];
    }
    return truncateLine([{ text: ` ${sel?.hint ?? ""}`, style: "text.subtle" }], w);
  }

  private footer(narrow: boolean, w: number): Line {
    let keys: string;
    if (this.focus === "choice") keys = "↑↓ move   Enter pick   Esc back";
    else if (this.focus === "detail") keys = "Esc back";
    else if (this.searching) keys = "↑↓ move   Enter open   Esc clear";
    else if (this.focus === "sections") {
      keys = narrow
        ? "↑↓ move   Enter open   / search   Esc close"
        : "↑↓ move   → open   / search   Tab this folder   Esc close";
    } else {
      keys = narrow
        ? "↑↓ move   Enter change   ← back"
        : "↑↓ move   Enter change   ← back   / search   Tab this folder";
    }
    return truncateLine([{ text: ` ${keys}`, style: "text.subtle" }], w);
  }

  private wideBody(env: SettingsEnv, w: number, rows: number): Line[] {
    const sideW = Math.min(16, Math.max(13, Math.floor(w / 5)));
    const paneW = w - sideW - 3;
    const side = this.sectionRows(sideW, rows);
    const pane = this.paneRows(env, paneW, rows);
    const out: Line[] = [];
    for (let i = 0; i < rows; i++) {
      const left = padTo(side[i] ?? [], sideW);
      const right = pane[i] ?? [];
      out.push([...left, { text: " │ ", style: "border" }, ...right]);
    }
    return out;
  }

  private narrowBody(env: SettingsEnv, w: number, rows: number): Line[] {
    if (this.focus === "sections" && !this.query) return this.sectionRows(w, rows, true);
    return this.paneRows(env, w, rows);
  }

  private sectionRows(width: number, rows: number, withHints = false): Line[] {
    const out: Line[] = [];
    const active = this.focus === "sections";
    SECTIONS.forEach((s, i) => {
      if (out.length >= rows) return;
      const on = i === this.section && !this.query;
      const mark = on ? "▸ " : "  ";
      let line: Line = [
        { text: mark, style: on ? "accent" : "text.subtle" },
        { text: s.label, style: on ? "accent" : "text" },
      ];
      if (withHints) {
        const gap = Math.max(2, 14 - stringWidth(s.label));
        line.push({ text: " ".repeat(gap) + s.hint, style: "text.subtle" });
      }
      line = truncateLine(line, width);
      out.push(on && active ? withBg(line, "bg.selection", width) : line);
    });
    return out;
  }

  private paneRows(env: SettingsEnv, width: number, rows: number): Line[] {
    if (this.focus === "choice" && this.choice) return this.choiceRows(width, rows);
    const list = this.options();
    if (list.length === 0) {
      return [
        [
          {
            text: this.query ? "  No setting matches." : "  Nothing here yet.",
            style: "text.subtle",
          },
        ],
      ];
    }
    // Keep the selected row on screen.
    const idx = Math.min(this.index, list.length - 1);
    if (idx < this.top) this.top = idx;
    if (idx >= this.top + rows) this.top = idx - rows + 1;
    this.top = Math.max(0, Math.min(this.top, Math.max(0, list.length - rows)));
    const active = this.focus === "options" || this.focus === "choice";
    const out: Line[] = [];
    for (const [i, o] of list.slice(this.top, this.top + rows).entries()) {
      const on = this.top + i === idx && active;
      out.push(optionRow(o, env, width, on, this.query ? sectionLabel(o.section) : undefined));
    }
    return out;
  }

  private choiceRows(width: number, rows: number): Line[] {
    const c = this.choice as ChoiceState;
    const labelW = Math.max(...c.items.map((i) => stringWidth(i.label))) + 2;
    const swatchCols = Math.max(0, ...c.items.map((i) => (i.swatch ? swatchWidth(i.swatch) : 0)));
    const out: Line[] = [[{ text: ` ${c.title}`, style: "accent" }], []];
    const room = Math.max(1, rows - out.length);
    // Display rows: a heading above the first item of each group, then the items.
    const display: ({ heading: string } | { item: Choice; at: number })[] = [];
    let lastGroup: string | undefined;
    c.items.forEach((item, at) => {
      if (item.group && item.group !== lastGroup) display.push({ heading: item.group });
      lastGroup = item.group;
      display.push({ item, at });
    });
    const selectedRow = display.findIndex((d) => "item" in d && d.at === c.index);
    const start = Math.max(0, Math.min(selectedRow - Math.floor(room / 2), display.length - room));
    for (const entry of display.slice(start, start + room)) {
      if ("heading" in entry) {
        out.push([{ text: ` ${entry.heading}`, style: "text.subtle" }]);
        continue;
      }
      const { item } = entry;
      const on = entry.at === c.index;
      const here = c.current !== undefined && item.value === c.current;
      let line: Line = [
        { text: on ? " ▸ " : "   ", style: on ? "accent" : "text.subtle" },
        { text: item.label, style: on ? "accent" : "text" },
        { text: here ? " ●" : "  ", style: "text.subtle" },
      ];
      if (swatchCols > 0) {
        line.push({
          text: " ".repeat(Math.max(0, labelW - stringWidth(item.label) - 2) + 1),
          style: "text",
        });
        if (item.swatch) line.push(...swatchSpans(item.swatch));
        else line.push({ text: " ".repeat(swatchCols), style: "text" });
        line.push({ text: "  ", style: "text" });
        if (item.hint) line.push({ text: item.hint, style: "text.subtle" });
      } else if (item.hint) {
        line.push({
          text: " ".repeat(Math.max(1, labelW - stringWidth(item.label))),
          style: "text",
        });
        line.push({ text: item.hint, style: "text.subtle" });
      }
      line = truncateLine(line, width);
      out.push(on ? withBg(line, "bg.selection", width) : line);
    }
    return out;
  }

  private detailBody(w: number, rows: number): Line[] {
    const d = this.detail as { title: string; lines: string[] };
    const out: Line[] = [[{ text: ` ${d.title}`, style: "accent" }], []];
    for (const l of d.lines.slice(0, rows - 2))
      out.push(truncateLine([{ text: ` ${l}`, style: "text" }], w));
    return out;
  }
}

function sectionLabel(id: SectionId): string {
  return SECTIONS.find((s) => s.id === id)?.label ?? "";
}

function readKey(env: SettingsEnv, key: string): unknown {
  let node: unknown = env.settings;
  for (const part of key.split(".")) {
    if (typeof node !== "object" || node === null) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Pads a line with spaces to exactly `width` columns (or cuts it). */
function padTo(line: Line, width: number): Line {
  const cut = truncateLine(line, width);
  const pad = width - lineWidth(cut);
  return pad > 0 ? [...cut, { text: " ".repeat(pad) }] : cut;
}

/** Left part, then spaces, then the right part flush with the edge. */
function spread(left: Line, right: Line, width: number): Line {
  const gap = width - lineWidth(left) - lineWidth(right);
  if (gap < 1) return truncateLine(left, width);
  return [...left, { text: " ".repeat(gap) }, ...right];
}

/** One option row: label on the left, value dim and flush right. */
function optionRow(
  o: SettingOption,
  env: SettingsEnv,
  width: number,
  selected: boolean,
  section?: string,
): Line {
  const dim = Boolean(o.disabled);
  const labelW = stringWidth(o.label) + (section ? stringWidth(section) + 2 : 0);
  // The label has priority; a long value (a file path, a model id) is cut in the middle.
  const full = displayValue(o, env);
  const value = truncateMiddle(full, Math.max(8, width - labelW - 5));
  const valueW = stringWidth(value);
  const labelRoom = Math.max(6, width - valueW - 3);
  const labelStyle = selected ? "accent" : dim ? "text.subtle" : "text";
  const left: Line = truncateLine(
    [
      { text: selected ? "▸ " : "  ", style: selected ? "accent" : "text.subtle" },
      { text: o.label, style: labelStyle },
      ...(section ? [{ text: `  ${section}`, style: "text.subtle" }] : []),
    ],
    labelRoom,
  );
  const gap = Math.max(1, width - lineWidth(left) - valueW - 1);
  const line: Line = [
    ...left,
    { text: " ".repeat(gap) },
    { text: value, style: "text.subtle" },
    { text: " " },
  ];
  return selected
    ? withBg(truncateLine(line, width), "bg.selection", width)
    : truncateLine(line, width);
}
