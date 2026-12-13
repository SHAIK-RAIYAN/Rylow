import { DEFAULT_SLASH_COMMANDS, type SelectorItem, stringWidth, wrapRuns } from "@rylow/tui";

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
export function renderHelpTopic(topic: HelpTopic, width = 76): string {
  return [topic.title, "", ...formatHelpRows(topic.rows, width)].join("\n");
}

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

export const HELP_TOPICS: Record<string, HelpTopic> = {
  quickstart: topic(
    "quickstart",
    "Getting Started",
    "First run, setup wizard, and basic workflow",
    [
      [
        "Setup wizard",
        "Run /setup anytime to pick your provider, model, and reasoning effort with arrow-key menus.",
      ],
      [
        "Asking Rylow",
        "Type your coding goal in the prompt, e.g. 'Add unit tests for auth.ts'. Rylow inspects files, plans, edits code, and runs checks.",
      ],
      [
        "Slash commands",
        "Type / to see suggestions for every command. Examples: /model switches models, /undo reverts file changes.",
      ],
    ],
  ),

  usage: topic("usage", "Basic Usage", "Prompts, multiline editing, slash commands, and costs", [
    ["Send a prompt", "Type your instruction and press Enter."],
    ["New line", "Shift+Enter, Alt+Enter or Ctrl+J, or end the line with \\ and press Enter."],
    ["Slash commands", "Type / followed by a command name; Tab completes it."],
    ["Check costs", "/cost shows token use and the budget."],
    ["Clear input", "Ctrl+C once clears the composer."],
    ["Stop a turn", "Esc or Ctrl+C while an agent turn is running."],
  ]),

  keys: topic("keys", "Keyboard Shortcuts", "Navigation, completion, editing, and cancellation", [
    ["Enter", "Send the prompt, confirm a menu item, or run the highlighted action."],
    ["Shift+Enter", "Insert a newline (also Alt+Enter, Ctrl+J, or end the line with \\)."],
    ["Tab", "Accept the autocomplete suggestion."],
    ["Escape", "Dismiss suggestions or a selector; interrupt a running turn."],
    [
      "Up / Down",
      "Move through suggestions, selectors, or history; scroll a long diff in an approval.",
    ],
    ["Left / Right", "Move the cursor in the composer."],
    ["Home / End", "Jump to the start or end of the line."],
    ["Ctrl+C", "Cancel the running turn, clear the prompt, or (twice) exit."],
    ["Ctrl+D", "Exit on an empty prompt."],
  ]),

  models: topic(
    "models",
    "Models & Providers",
    "Switching models, API keys, reasoning effort, and Ollama",
    [
      [
        "Pick a model",
        "/model opens the selector; /model <provider>/<model-id> switches directly.",
      ],
      ["List models", "rylow model list (refresh with rylow model refresh)."],
      ["Reasoning effort", "/effort [minimal | low | medium | high | max]."],
      ["Credentials", "/login [provider] and /logout [provider]."],
      ["Local models", "Run Ollama at http://127.0.0.1:11434; no API key needed."],
    ],
  ),

  tools: topic(
    "tools",
    "File Editing & Tools",
    "Autonomous tools: edit_file, apply_patch, shell, run_check",
    [
      ["read_file", "Read a whole file or a slice (R0, safe)."],
      ["edit_file", "Exact text replacement in an existing file (R1)."],
      ["write_file", "Create a file or replace its content (R1)."],
      ["apply_patch", "Multi-file patch, all or nothing (R1)."],
      ["shell", "Run a command in your shell (R2)."],
      ["run_check", "Run the project's test, lint or typecheck (R1)."],
      ["git_status, git_diff", "Inspect repository state and uncommitted changes."],
      ["/undo", "Revert file changes from the shadow-git checkpoints."],
      ["/review", "Review the current diff with model reviewers."],
    ],
  ),

  safety: topic(
    "safety",
    "Safety & Approvals",
    "Approval modes (ask/plan/auto/yolo) and risk levels (R0-R3)",
    [
      ["Risk levels", ""],
      ["R0 read", "File reads and directory listings."],
      ["R1 write", "File edits, writes and patches (checkpointed)."],
      ["R2 execute", "Shell commands and external processes."],
      ["R3 dangerous", "Always asks; 'always allow' is never offered."],
      ["Approval modes (/mode <mode>)", ""],
      ["ask", "Default: asks before R1 and R2 actions."],
      ["plan", "Read-only exploration and planning; no edits."],
      ["auto-edit", "Approves R1 edits; asks for R2 commands."],
      ["auto", "Approves safe checks; asks for changes it cannot verify."],
      ["yolo", "Runs on its own (needs permissions.allowYolo); use with care."],
    ],
  ),

  recovery: topic(
    "recovery",
    "Sessions & Recovery",
    "Checkpoints, /undo, /compact, /recall, and /resume",
    [
      [
        "Checkpoints",
        "Rylow snapshots the workspace before every file change; /undo restores the latest one.",
      ],
      ["/compact [focus]", "Summarize older turns to free up context without losing the thread."],
      ["/recall <query>", "Full-text search through earlier tool output and messages."],
      ["/resume [id]", "Pick up a previous session where you left off."],
    ],
  ),

  config: topic("config", "Configuration", "Settings file, project AGENTS.md rules, and themes", [
    ["Global settings", "~/.rylow/settings.json"],
    ["Project settings", ".rylow/settings.json"],
    ["Project rules", "AGENTS.md in the workspace root (/init writes one)."],
    [
      "Themes",
      "/theme [name]; custom themes live in ~/.rylow/themes/*.json; ui.colors overrides single colors.",
    ],
    ["MCP servers", "/mcp [list | presets | refresh]"],
    ["Agent skills", "/skills [list | trust <name> | block <name>]"],
  ]),

  troubleshooting: topic(
    "troubleshooting",
    "Troubleshooting",
    "Common errors, API key issues, approvals, and terminal glitches",
    [
      [
        "API key not configured",
        "Run /login <provider>, or set GEMINI_API_KEY, ANTHROPIC_API_KEY or OPENAI_API_KEY.",
      ],
      ["Unwanted file changes", "Run /undo to roll the workspace back to the last snapshot."],
      ["Context nearly full", "Run /compact to summarize older turns."],
      [
        "Prompt looks displaced on Windows",
        "Use PowerShell 7+ or Windows Terminal with UTF-8 output.",
      ],
      ["Boxes or symbols look wrong", "Start with --ascii, or set ui.ascii in settings."],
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
    label: "All Commands Quick Reference",
    description: "Display summary list of all available slash commands",
  });
  return items;
}

const KEYBINDINGS: HelpRow[] = [
  ["Enter", "Send the message, run the action, confirm the selection."],
  ["New line", "Shift+Enter, Alt+Enter, Ctrl+J, or end the line with \\ and press Enter."],
  ["Tab", "Accept the slash command suggestion."],
  ["Escape", "Dismiss suggestions or a selector; interrupt a running turn."],
  ["Up / Down", "Move through suggestions, selector options, or input history."],
  ["Left / Right", "Move the cursor in the composer."],
  ["Ctrl+C", "Cancel the active turn or clear the input (press twice to exit)."],
];

/**
 * The command list and key cheat-sheet as plain text for `width` columns. The
 * command rows come from the slash command registry the autocomplete popup
 * uses, so /help and the popup never disagree.
 */
export function getHelpSummary(width = 80): string {
  const commands: HelpRow[] = DEFAULT_SLASH_COMMANDS.map((c) => [
    c.args ? `${c.command} ${c.args}` : c.command,
    c.description,
  ]);
  return [
    "Rylow Commands & Help Quick Reference:",
    "",
    "Commands:",
    ...formatHelpRows(commands, width),
    "",
    "Keybindings:",
    ...formatHelpRows(KEYBINDINGS, width),
    "",
    `Help topics: /help ${Object.keys(HELP_TOPICS).join(" | ")}`,
  ].join("\n");
}
