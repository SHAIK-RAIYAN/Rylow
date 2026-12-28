import {
  type AutocompleteItem,
  DEFAULT_SLASH_COMMANDS,
  type SelectorItem,
  stringWidth,
  wrapRuns,
} from "@rylow/tui";
import { MODE_DESCRIPTIONS } from "./commands/shared.js";

/** One help row: a label (command, key, term) and its explanation. A row with no text is a sub-heading. */
export type HelpRow = readonly [label: string, text: string];

export interface HelpTopic {
  id: string;
  title: string;
  summary: string;
  rows: readonly HelpRow[];
  /** The topic as plain text at the classic 76 columns (see `renderHelpTopic` for other widths). */
  readonly content: string;
}

/** Plain-text lines for `rows`, as a two-column table that fits `width` columns. */
export function formatHelpRows(rows: readonly HelpRow[], width: number): string[] {
  const total = Math.max(24, width - 1);
  const indent = 2;
  const labels = rows.filter(([, text]) => text).map(([label]) => stringWidth(label));
  const widest = labels.length > 0 ? Math.max(...labels) : 0;
  // Two columns when the explanation column keeps at least 24 columns; else stack.
  const stacked = total - indent - widest - 2 < 24;
  const labelCol = stacked ? 0 : Math.min(widest, Math.floor(total * 0.38));
  const out: string[] = [];
  for (const [label, text] of rows) {
    if (!text) {
      if (out.length > 0) out.push("");
      out.push(label);
      continue;
    }
    if (stacked) {
      out.push(`${" ".repeat(indent)}${label}`);
      for (const l of wrapRuns([{ text }], total - indent - 4)) {
        out.push(`${" ".repeat(indent + 4)}${l.map((s) => s.text).join("")}`);
      }
      continue;
    }
    const wrapped = wrapRuns([{ text }], total - indent - labelCol - 2).map((l) =>
      l.map((s) => s.text).join(""),
    );
    const shownLabel =
      stringWidth(label) > labelCol ? `${label.slice(0, Math.max(1, labelCol - 1))}…` : label;
    wrapped.forEach((line, i) => {
      const head =
        i === 0
          ? shownLabel + " ".repeat(Math.max(0, labelCol - stringWidth(shownLabel)))
          : " ".repeat(labelCol);
      out.push(`${" ".repeat(indent)}${head}  ${line}`);
    });
  }
  return out;
}

/** A topic rendered for the terminal: title, then a table that adapts to `width`. */
export function renderHelpTopic(
  topic: HelpTopic,
  width = 76,
  opts: { voice?: boolean | undefined } = {},
): string {
  const rows = opts.voice && topic.id === "keys" ? [...topic.rows, ...VOICE_KEY_ROWS] : topic.rows;
  return [topic.title, "", ...formatHelpRows(rows, width)].join("\n");
}

/** Keys that work only while voice input is on. */
export const VOICE_KEY_ROWS: readonly HelpRow[] = [
  ["Hold Space", "Hold 1 second to talk, let go to stop. Words appear in the prompt; Enter sends."],
  ["Ctrl+Space", "Voice on/off: start or stop talking. Esc cancels."],
];

function topic(id: string, title: string, summary: string, rows: HelpRow[]): HelpTopic {
  const t: HelpTopic = {
    id,
    title,
    summary,
    rows,
    get content() {
      return renderHelpTopic(t, 76);
    },
  };
  return t;
}

/**
 * Every key the app reacts to, in one place: /help keys, /help all and the "?"
 * panel are all built from this list, so what they say is what the keys do.
 */
export const KEY_ROWS: readonly HelpRow[] = [
  ["Enter", "Send the prompt, or confirm a menu item."],
  ["Shift+Enter", "New line (also Alt+Enter, Ctrl+J, or end the line with \\)."],
  ["Tab", "Complete the highlighted command, or insert the highlighted file."],
  ["Shift+Tab", "Cycle the approval mode: ask, auto-edit, auto, plan."],
  ["?", "On an empty prompt: show or hide the shortcuts."],
  ["!", "On an empty prompt: shell mode, run a command (it still asks first)."],
  ["@", "Mention a file: type @ and a few letters, Tab or Enter inserts the path."],
  ["Esc", "Close suggestions; deny an approval; skip a question; interrupt a running turn."],
  ["Esc Esc", "Clear what you typed; Up or Ctrl+Z brings it back."],
  ["Up / Down", "Move between lines of the prompt, then through prompt history."],
  ["Ctrl+R", "Search prompt history: type, Ctrl+R for older, Enter to use, Esc to cancel."],
  ["Ctrl+G", "Edit the prompt in $VISUAL or $EDITOR (Notepad on Windows)."],
  ["Ctrl+A / Ctrl+E", "Start / end of the line (Home / End: start / end of the row)."],
  [
    "Ctrl+K / U / W",
    "Cut to the end of the line / to its start / the word before; Ctrl+Y pastes it back.",
  ],
  [
    "Alt+B / Alt+F",
    "Move one word left / right (Ctrl+Left and Ctrl+Right too); Alt+D deletes the next word.",
  ],
  ["PgUp / PgDn", "Scroll the conversation (the mouse wheel does too)."],
  ["End / Ctrl+End", "Jump to the latest message (End: only on an empty prompt)."],
  ["Ctrl+O", "Expand or collapse the latest tool output (Alt+O: all of it)."],
  ["Ctrl+C", "Interrupt a running turn; clear the prompt; press twice to exit."],
  ["Ctrl+D", "Exit on an empty prompt."],
  ["Shift+drag", "Select text with the mouse (most terminals; ui.mouse=false frees it)."],
];

export const HELP_TOPICS: Record<string, HelpTopic> = {
  quickstart: topic("quickstart", "Getting Started", "First run, setup, and the basic workflow", [
    ["Set up", "/setup picks a provider, key and model in three short steps."],
    ["Ask", "Type a goal, e.g. 'add unit tests for auth.ts'. Rylow reads, edits and runs checks."],
    ["Commands", "Type / to see them. /model switches model, /undo reverts file changes."],
    ["Shell", "Start a line with ! to run a command yourself, e.g. !npm test."],
  ]),

  usage: topic("usage", "Basic Usage", "Prompts, multiline editing, and costs", [
    ["Send a prompt", "Type your instruction and press Enter."],
    ["New line", "Shift+Enter, Alt+Enter or Ctrl+J, or end the line with \\ and press Enter."],
    ["Slash commands", "Type / and a command name; Tab completes it."],
    ["Files", "Type @ and a few letters to point at a file; Tab inserts the path."],
    ["Earlier prompts", "Up walks the history; Ctrl+R searches it."],
    [
      "Long prompts",
      "Ctrl+G edits the prompt in your editor; big pastes show as [Pasted text #1].",
    ],
    ["A path as prompt", "Start with // (e.g. //usr/bin/node) to send text that begins with a /."],
    ["Check costs", "/cost shows token use and the budget."],
    ["Stop a turn", "Esc or Ctrl+C while a turn is running."],
  ]),

  keys: topic("keys", "Keyboard Shortcuts", "Navigation, completion, editing, and cancelling", [
    ...KEY_ROWS,
  ]),

  models: topic("models", "Models & Providers", "Switching models, API keys, effort, and Ollama", [
    ["Pick a model", "/model opens the selector; /model <provider>/<model-id> switches directly."],
    ["List models", "rylow model list (refresh with rylow model refresh)."],
    ["Effort", "/effort [minimal | low | medium | high | max]: lower is faster and cheaper."],
    [
      "Keys",
      "/connect [provider] adds a key or picks a free or local model; /logout [provider] removes one.",
    ],
    ["Local models", "Run Ollama at http://127.0.0.1:11434; no API key needed."],
  ]),

  tools: topic("tools", "File Editing & Tools", "What Rylow can do in your folder", [
    ["Read", "Read files, list folders, search text. Never asks."],
    ["Edit", "edit_file, write_file and apply_patch change files; checkpointed, so /undo works."],
    ["Run", "shell runs a command; run_check runs the project's tests, lint or typecheck."],
    ["Git", "git_status and git_diff show the repository state."],
    ["/undo", "Revert the last file changes."],
    ["/review", "Review the current diff with model reviewers."],
  ]),

  safety: topic("safety", "Safety & Approvals", "Approval modes and what each one asks", [
    ["ask", MODE_DESCRIPTIONS.ask],
    ["plan", MODE_DESCRIPTIONS.plan],
    ["auto-edit", MODE_DESCRIPTIONS["auto-edit"]],
    ["auto", MODE_DESCRIPTIONS.auto],
    ["yolo", MODE_DESCRIPTIONS.yolo],
    ["Change mode", "Shift+Tab cycles ask, auto-edit, auto, plan; /mode picks any."],
    ["Dangerous actions", "Deleting data always asks, and 'always allow' is never offered."],
  ]),

  recovery: topic(
    "recovery",
    "Sessions & Recovery",
    "Checkpoints, /undo, /compact, /recall, and /resume",
    [
      ["Checkpoints", "Rylow snapshots the folder before every file change; /undo restores it."],
      ["/compact [focus]", "Summarize older turns to free up context."],
      ["/recall <query>", "Search earlier tool output and messages."],
      ["/resume [id]", "Pick up a previous session where you left off."],
    ],
  ),

  config: topic("config", "Configuration", "Settings, project rules, and themes", [
    ["Global settings", "~/.rylow/settings.json"],
    ["Project settings", ".rylow/settings.json"],
    ["Project rules", "AGENTS.md in the folder root (/init writes one)."],
    ["Themes", "/theme [name]; custom themes live in ~/.rylow/themes/*.json."],
    ["MCP servers", "/mcp [list | presets | refresh]"],
    ["Skills", "/skills [list | trust <name> | block <name>]"],
  ]),

  troubleshooting: topic(
    "troubleshooting",
    "Troubleshooting",
    "API keys, approvals, and terminal glitches",
    [
      ["API key not working", "Run /connect <provider>, or set the provider's API key variable."],
      ["Unwanted file changes", "Run /undo to roll the folder back to the last snapshot."],
      ["Context nearly full", "Run /compact to summarize older turns."],
      ["Prompt looks displaced", "Use PowerShell 7+ or Windows Terminal with UTF-8 output."],
      ["Boxes or symbols look wrong", "Start with --ascii, or set ui.ascii in settings."],
      ["Cannot select text", "Hold Shift while dragging, or set ui.mouse to false."],
    ],
  ),
};

export function getHelpTopicItems(): SelectorItem<string>[] {
  const items: SelectorItem<string>[] = Object.values(HELP_TOPICS).map((t) => ({
    id: t.id,
    label: t.title,
    description: t.summary,
  }));
  items.push({
    id: "all",
    label: "All commands",
    description: "Every slash command, grouped",
  });
  return items;
}

/** Commands that are another command under a second name: listed with the real one, not alone. */
const ALIASES: Record<string, string> = {
  "/todo": "/tasks",
  "/provider": "/platform",
  "/login": "/connect",
  "/exit": "/quit",
};

/** Command groups for /help all, most used first. Commands not listed fall into "Advanced". */
const COMMAND_GROUPS: ReadonlyArray<readonly [title: string, commands: readonly string[]]> = [
  [
    "Essentials",
    [
      "/help",
      "/model",
      "/mode",
      "/clear",
      "/new",
      "/resume",
      "/undo",
      "/diff",
      "/status",
      "/cost",
      "/compact",
      "/init",
      "/connect",
    ],
  ],
  [
    "Session",
    ["/sessions", "/tasks", "/context", "/recall", "/memory", "/git", "/review", "/agents"],
  ],
  ["Models", ["/effort", "/theme", "/settings", "/platform", "/logout", "/setup"]],
];

function describe(c: AutocompleteItem, aliases: string[]): HelpRow {
  const alias = aliases.length > 0 ? ` (also ${aliases.join(", ")})` : "";
  return [c.args ? `${c.command} ${c.args}` : c.command, `${c.description}${alias}`];
}

/** Registry commands in groups (aliases folded into their command), as help rows per group. */
function groupedCommands(): Array<[string, HelpRow[]]> {
  const byName = new Map(DEFAULT_SLASH_COMMANDS.map((c) => [c.command, c]));
  const aliasesOf = new Map<string, string[]>();
  for (const [alias, target] of Object.entries(ALIASES)) {
    if (byName.has(alias)) aliasesOf.set(target, [...(aliasesOf.get(target) ?? []), alias]);
  }
  const placed = new Set<string>();
  const groups: Array<[string, HelpRow[]]> = [];
  for (const [title, names] of COMMAND_GROUPS) {
    const rows: HelpRow[] = [];
    for (const name of names) {
      const c = byName.get(name);
      if (!c) continue;
      placed.add(name);
      rows.push(describe(c, aliasesOf.get(name) ?? []));
    }
    if (rows.length > 0) groups.push([title, rows]);
  }
  const rest: HelpRow[] = [];
  for (const c of DEFAULT_SLASH_COMMANDS) {
    if (placed.has(c.command) || ALIASES[c.command]) continue;
    rest.push(describe(c, aliasesOf.get(c.command) ?? []));
  }
  if (rest.length > 0) groups.push(["Advanced", rest]);
  return groups;
}

/** Commands shown in the short overview: the first few of "Essentials" that exist. */
const OVERVIEW_COMMANDS = 8;

/**
 * The short overview /help prints where there is no menu: what to type, the
 * handful of commands most people use, the keys that matter, and where more is.
 */
export function getHelpSummary(width = 80, opts: { voice?: boolean | undefined } = {}): string {
  const essentials = groupedCommands().find(([title]) => title === "Essentials")?.[1] ?? [];
  const keys: HelpRow[] = [
    ["Shift+Tab", "Change the approval mode."],
    ["Esc", "Interrupt (or deny an approval)."],
    ["?", "Show all shortcuts."],
    ["PgUp / PgDn", "Scroll the conversation."],
  ];
  if (opts.voice) keys.splice(1, 0, ["Hold Space", "Talk. Ctrl+Space turns talking on and off."]);
  return [
    "Rylow help",
    "",
    "Ask",
    "  Type a goal and press Enter. Shift+Enter adds a line.",
    "  Start a line with ! to run a shell command (it still asks first).",
    "",
    "Most used",
    ...formatHelpRows(essentials.slice(0, OVERVIEW_COMMANDS), width),
    "",
    "Keys",
    ...formatHelpRows(keys, width),
    "",
    `More: /help all (every command) or /help ${Object.keys(HELP_TOPICS).join(" | ")}`,
  ].join("\n");
}

/** Every command, grouped (Essentials, Session, Models, Advanced), aliases folded in, then the keys. */
export function getHelpAll(width = 80, opts: { voice?: boolean | undefined } = {}): string {
  const out: string[] = ["Rylow commands"];
  for (const [title, rows] of groupedCommands()) {
    out.push("", title, ...formatHelpRows(rows, width));
  }
  out.push(
    "",
    "Keys",
    ...formatHelpRows(opts.voice ? [...KEY_ROWS, ...VOICE_KEY_ROWS] : KEY_ROWS, width),
    "",
    "Topics: /help quickstart | keys | ...",
  );
  return out.join("\n");
}

/**
 * Rows of the compact shortcuts panel ("?" on an empty prompt): at most eight rows
 * of two columns when there is room, one column otherwise.
 */
export function shortcutsPanelRows(width: number, opts: { voice?: boolean } = {}): string[] {
  // Most useful first: a narrow terminal shows only the first eight.
  let items: Array<[string, string]> = [
    ["/", "commands"],
    ["@", "mention a file"],
    ["!", "run a shell command"],
    ["Shift+Enter", "new line"],
    ["Ctrl+R", "search history"],
    ["Ctrl+G", "edit in $EDITOR"],
    ["Shift+Tab", "change approval mode"],
    ["Shift+drag", "select text"],
    ["Enter", "send"],
    ["Esc", "interrupt / deny / skip"],
    ["Esc Esc", "clear prompt (Up undoes)"],
    ["Ctrl+K/U/W", "cut; Ctrl+Y pastes"],
    ["Alt+B/F", "word left / right"],
    ["PgUp/PgDn", "scroll"],
    ["Ctrl+O", "expand tool output"],
    ["Ctrl+C", "clear, then exit"],
  ];
  // Voice comes right after the prefixes, so even the narrow one-column panel shows it: the two
  // voice keys when voice is on, or /voice when it is off (so it can be found). The least
  // needed keys make room, and the panel stays eight rows.
  const voiceRows: [string, string][] = opts.voice
    ? [
        ["Hold Space", "talk"],
        ["Ctrl+Space", "voice on/off"],
      ]
    : [["/voice", "talk instead of typing"]];
  const drop = new Set(opts.voice ? ["Alt+B/F", "PgUp/PgDn"] : ["Alt+B/F"]);
  const rest = items.filter(([k]) => !drop.has(k));
  const pick = (k: string) => rest.find(([n]) => n === k) as [string, string];
  const early = ["/", "@", "!", "Shift+Enter", "Ctrl+R", "Shift+drag"];
  items = [
    pick("/"),
    pick("@"),
    pick("!"),
    ...voiceRows,
    pick("Shift+Enter"),
    pick("Ctrl+R"),
    pick("Shift+drag"),
    ...rest.filter(([k]) => !early.includes(k)),
  ];
  const cell = ([k, d]: [string, string]) => `${k.padEnd(11)} ${d}`;
  const half = Math.ceil(items.length / 2);
  const colWidth = Math.max(...items.map((i) => stringWidth(cell(i)))) + 2;
  if (width - 3 >= colWidth * 2) {
    const rows: string[] = [];
    for (let i = 0; i < half; i++) {
      const left = items[i] as [string, string];
      const right = items[i + half];
      const l = cell(left);
      rows.push(right ? `${l}${" ".repeat(colWidth - stringWidth(l))}${cell(right)}` : l);
    }
    return rows;
  }
  return items.slice(0, 8).map(cell);
}
