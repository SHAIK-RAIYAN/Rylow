import { flashStyle, SCANNER_CELLS, scannerSpans } from "../motion/fx.js";
import type { Line, StyledSpan } from "../renderer/interface.js";
import { diffViewComponent } from "./diff-view.js";
import { formatElapsed, formatWholeSeconds, spinnerGlyph } from "./spinner.js";
import type { Component, RenderCtx } from "./types.js";
import { lineWidth, oneLine, stringWidth, truncateLine, truncateMiddle } from "./utils.js";

export type ToolCardState =
  | "queued"
  | "running"
  | "awaiting-approval"
  | "succeeded"
  | "failed"
  | "cancelled";

export interface ToolCardProps {
  name: string;
  state: ToolCardState;
  /** The call's arguments; the card shows the primary one (see `primaryArgOf`). */
  args?: string | Record<string, unknown> | undefined;
  /** Elapsed time: live while running (now - start), final once done. */
  elapsedMs?: number | undefined;
  risk?: "R0" | "R1" | "R2" | "R3" | undefined;
  /** One short result summary, e.g. "84 lines" or "+3 −1". */
  summary?: string | undefined;
  /** Show the summary in the error color (a shell exit code other than 0). */
  summaryIsError?: boolean | undefined;
  /** The tool's error text as the model saw it; the card shows a human one-line version. */
  error?: string | undefined;
  /** Last lines of live output, shown while running. */
  outputPreview?: string[] | undefined;
  /** The finished call's output (a shell command's stdout/stderr). Collapsed to a few lines. */
  output?: string | undefined;
  diff?: string | undefined;
  /** Show all of the output / diff / error instead of the collapsed view (ctrl+o). */
  expanded?: boolean | undefined;
  /** Print the approval key hints under the card (the approval card normally owns them). */
  showApprovalKeys?: boolean | undefined;
}

/** A running tool this long gets an indeterminate scanner (or a spinner) on its row. */
export const SCANNER_AFTER_MS = 3000;

/** Rows of output a collapsed card shows, the summary row included. */
export const COLLAPSED_OUTPUT_ROWS = 3;
/** Rows of a diff a collapsed card shows. */
export const COLLAPSED_DIFF_ROWS = 12;
/** An expanded card still stops somewhere; the rest is counted, never silently dropped. */
const EXPANDED_MAX_ROWS = 400;
const EXPAND_HINT = "(ctrl+o to expand)";

interface Glyph {
  unicode: string;
  ascii: string;
  token: string;
}

const BULLET: Glyph = { unicode: "●", ascii: "*", token: "tool.success" };
const GLYPHS: Record<Exclude<ToolCardState, "running">, Glyph> = {
  queued: { unicode: "○", ascii: "o", token: "tool.queued" },
  "awaiting-approval": { unicode: "⏸", ascii: "||", token: "tool.approval" },
  succeeded: BULLET,
  failed: { unicode: "✗", ascii: "x", token: "tool.error" },
  cancelled: { unicode: "●", ascii: "-", token: "tool.cancelled" },
};
const RUNNING: Glyph = { unicode: "●", ascii: "*", token: "tool.running" };

function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

const VERBS: Record<string, string> = {
  read_file: "Read",
  read_many: "Read",
  edit_file: "Edit",
  write_file: "Write",
  apply_patch: "Patch",
  delete_path: "Delete",
  move_path: "Move",
  list_dir: "List",
  grep: "Search",
  glob: "Find",
  shell: "Bash",
  run_check: "Check",
  web_fetch: "Fetch",
  web_search: "Search web",
  git_status: "Git status",
  git_diff: "Git diff",
  git_log: "Git log",
  git_commit: "Git commit",
  update_settings: "Settings",
};

/**
 * The plain verb a tool is shown with: "Read", "Edit", "Bash", "Search"…
 * Unknown tools (plugins, MCP servers) get their own name, capitalised, with
 * a server prefix ("mcp__github__list_issues") cut to the tool part.
 */
export function toolVerb(name: string): string {
  const known = VERBS[name];
  if (known) return known;
  const last = name.split("__").pop() ?? name;
  const words = last.replace(/[_-]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : name;
}

/** Plain words for a risk tier, for the places that used to print "R2". */
export function riskLabel(risk: string | undefined): string {
  switch (risk) {
    case "R0":
      return "read-only";
    case "R1":
      return "changes files";
    case "R2":
      return "runs a command";
    case "R3":
      return "dangerous";
    default:
      return "";
  }
}

/**
 * The one argument worth showing for a call, per tool: a path for file tools,
 * the quoted pattern for grep, the command itself for shell, the host for
 * web_fetch.
 */
export function primaryArgOf(name: string, args: Record<string, unknown> | undefined): string {
  const a = args ?? {};
  const str = (k: string): string | undefined => {
    const v = a[k];
    return typeof v === "string" && v.trim() ? v : undefined;
  };
  switch (name) {
    case "read_file":
    case "edit_file":
    case "write_file":
    case "delete_path":
    case "list_dir":
      return str("path") ?? "";
    case "grep":
    case "glob": {
      const p = str("pattern");
      return p ? `"${oneLine(p)}"` : "";
    }
    case "shell":
      // What actually runs, not the model's description of it.
      return oneLine(str("command") ?? str("description") ?? "");
    case "run_check":
      return str("kind") ?? "";
    case "web_fetch": {
      const u = str("url");
      return u ? hostOf(u) : "";
    }
    case "web_search": {
      const q = str("query");
      return q ? `"${oneLine(q)}"` : "";
    }
    case "move_path":
      return `${str("from") ?? ""} → ${str("to") ?? ""}`.trim();
    case "read_many": {
      const paths = Array.isArray(a.paths) ? a.paths.filter((p) => typeof p === "string") : [];
      return paths.length <= 2 ? paths.join(", ") : `${paths.length} files`;
    }
    case "apply_patch":
      return "";
    case "update_settings": {
      const keys = Array.isArray(a.changes)
        ? a.changes
            .map((c) => (c && typeof c === "object" ? (c as { key?: unknown }).key : undefined))
            .filter((k): k is string => typeof k === "string")
        : [];
      return keys.join(", ");
    }
    default: {
      const first =
        str("path") ??
        str("command") ??
        str("query") ??
        str("pattern") ??
        str("url") ??
        str("name");
      if (first) return oneLine(first);
      for (const v of Object.values(a)) {
        if (typeof v === "string" && v.trim()) return oneLine(v);
        if (typeof v === "number" || typeof v === "boolean") return String(v);
      }
      return "";
    }
  }
}

function argText(props: ToolCardProps): string {
  if (typeof props.args === "string") return oneLine(props.args);
  return primaryArgOf(props.name, props.args);
}

/** Error codes the tools put in front of a message, and what a person reads instead. */
const ERROR_WORDS: Record<string, string> = {
  POLICY_DENIED: "Not allowed",
  NEEDS_APPROVAL: "Needs your approval",
  PATH_OUTSIDE_WORKSPACE: "Outside the project folder",
  PROTECTED_PATH: "Protected path",
  SECRET_PATH: "Protected path",
  NOT_FOUND: "Not found",
  NOT_READ: "File was not read first",
  STALE_READ: "File changed since it was read",
  IS_DIRECTORY: "That is a folder",
  NOT_A_DIRECTORY: "That is not a folder",
  FILE_EXISTS: "File already exists",
  FILE_TOO_LARGE: "File is too large",
  WRITE_FAILED: "Could not write the file",
  EDIT_NO_MATCH: "Text to replace not found",
  EDIT_AMBIGUOUS: "Text to replace matches more than once",
  INVALID_PATCH: "Patch could not be read",
  PATCH_CONFLICT: "Patch does not apply",
  PATCH_AMBIGUOUS: "Patch matches more than once",
  TOOL_INVALID_INPUT: "Invalid arguments",
  TOOL_UNKNOWN: "Unknown tool",
  TOOL_INTERRUPTED: "Interrupted",
  TOOL_ARGS_TRUNCATED: "Skipped: output limit reached",
  NOT_EXECUTED: "Skipped",
  OUT_OF_SCOPE: "Outside the allowed scope",
};
/** For these the code says more than the model-addressed sentence after it. */
const CODE_ONLY = new Set([
  "TOOL_ARGS_TRUNCATED",
  "NOT_EXECUTED",
  "TOOL_INTERRUPTED",
  "NEEDS_APPROVAL",
]);

const ERROR_CODE_RE = /^([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\s*[:-]\s*/;

/**
 * A tool error as a person reads it: the `CODE:` prefix is dropped (the code
 * itself becomes plain words when there is no better message), and the text is
 * one line. The real message stays whenever it says something specific.
 */
export function humanToolError(error: string | undefined): string {
  const first = (error ?? "").split("\n").find((l) => l.trim()) ?? "";
  const text = oneLine(first);
  if (!text) return "Failed";
  const m = ERROR_CODE_RE.exec(text);
  if (!m) return text;
  const code = m[1] as string;
  const rest = text.slice(m[0].length).trim();
  const word = ERROR_WORDS[code];
  if (word && (CODE_ONLY.has(code) || !rest)) return word;
  return rest || word || text;
}

/** Labels for the approval choices, shared with the approval card. */
export function approvalKeyHints(_risk?: string | undefined): StyledSpan[] {
  return [
    { text: "y", style: "accent" },
    { text: " yes   " },
    { text: "n", style: "error" },
    { text: " no   " },
    { text: "esc", style: "text.subtle" },
    { text: " deny" },
  ];
}

/** Rows under a header: the first behind "⎿", the rest aligned under it. */
function resultRows(
  lines: { text: string; style: string }[],
  total: number,
  ascii: boolean,
): Line[] {
  const corner = ascii ? "L" : "⎿";
  return lines.map((l, i) =>
    truncateLine(
      [
        { text: i === 0 ? `  ${corner} ` : "     ", style: "text.subtle" },
        { text: l.text, style: l.style },
      ],
      total,
    ),
  );
}

export const toolCardComponent: Component<ToolCardProps> = {
  id: "tool-card",
  render(props: ToolCardProps, ctx: RenderCtx): Line[] {
    const ascii = ctx.caps.unicode === "ascii";
    const total = Math.max(ctx.width, 20) - 1;
    const result: Line[] = [];
    const expanded = props.expanded === true;

    const meta = props.state === "running" ? RUNNING : (GLYPHS[props.state] ?? GLYPHS.queued);
    const motion = ctx.motion;
    const running = props.state === "running";
    const long = motion !== undefined && running && (props.elapsedMs ?? 0) >= SCANNER_AFTER_MS;
    const bar = long && motion?.scanner === "bar";
    // Long-running without colors: a plain spinner stands in for the dot.
    const spin = long && motion?.scanner === "spinner" ? spinnerGlyph(ctx) : "";
    const glyph = spin || (ascii ? meta.ascii : meta.unicode);
    // A finished glyph eases from bright to its colour (see ctx.fx.flash).
    const glyphStyle =
      motion && ctx.fx?.flash !== undefined && !running && props.state !== "queued"
        ? flashStyle(meta.token, ctx.fx.flash, motion)
        : meta.token;

    // Header: "● Verb arg" with the time on the right once it is worth saying.
    // With motion the live time counts whole seconds (it updates once a second) and appears
    // after the first; the final time keeps its tenth.
    const showTime =
      props.elapsedMs !== undefined &&
      (running
        ? !motion || props.elapsedMs >= 1000
        : props.state !== "queued" && props.elapsedMs >= 2000) &&
      props.state !== "awaiting-approval";
    const time = showTime
      ? motion && running
        ? formatWholeSeconds(props.elapsedMs ?? 0)
        : formatElapsed(props.elapsedMs ?? 0)
      : "";
    const timeCols = time ? stringWidth(time) + 2 : 0;

    const left: Line = [
      { text: `${glyph} `, style: glyphStyle },
      { text: toolVerb(props.name), style: "tool.name" },
    ];
    const tail: Line = [];
    if (props.state === "awaiting-approval") {
      tail.push(
        { text: " · ", style: "text.subtle" },
        { text: "waiting for approval", style: "tool.approval" },
      );
    }
    const arg = argText(props);
    const scanCols = bar ? SCANNER_CELLS + 1 : 0;
    const fixed = lineWidth(left) + lineWidth(tail) + timeCols + scanCols + (arg ? 1 : 0);
    const argRoom = Math.max(0, total - fixed);
    let argShown = "";
    if (arg && argRoom >= 4) {
      // A path keeps both ends; a command or pattern keeps its start.
      const pathLike = props.name !== "shell" && !arg.startsWith('"');
      argShown = pathLike
        ? truncateMiddle(arg, argRoom)
        : (truncateLine([{ text: arg }], argRoom)[0]?.text ?? "");
    }
    const header: Line = [...left];
    if (argShown) header.push({ text: ` ${argShown}`, style: "tool.args" });
    header.push(...tail);
    if (bar) header.push({ text: " " }, ...scannerSpans(ctx.fx?.scanStep ?? 0, ascii));
    if (time) {
      const gap = Math.max(1, total - lineWidth(header) - stringWidth(time));
      header.push({ text: " ".repeat(gap) }, { text: time, style: "text.subtle" });
    }
    result.push(truncateLine(header, total));

    const room = Math.max(4, total - 5);
    const clip = (t: string) => truncateLine([{ text: t }], room)[0]?.text ?? "";

    // Body, by state.
    if (props.state === "failed") {
      const lines = (props.error ?? "")
        .split("\n")
        .map((l) => oneLine(l))
        .filter(Boolean);
      const rows = [{ text: clip(humanToolError(props.error)), style: "tool.error" }];
      // More detail only on request: the first line is the message.
      if (expanded) {
        for (const l of lines.slice(1, 1 + EXPANDED_MAX_ROWS))
          rows.push({ text: clip(l), style: "tool.error" });
      }
      result.push(...resultRows(rows, total, ascii));
      if (!expanded && lines.length > 1) {
        result.push(...hintRows(lines.length - 1, total));
      } else if (expanded && lines.length - 1 > EXPANDED_MAX_ROWS) {
        // Past the expanded cap the rest is counted, as for output.
        result.push(...hintRows(lines.length - 1 - EXPANDED_MAX_ROWS, total, true));
      }
      return result;
    }

    if (props.state === "cancelled") {
      result.push(...resultRows([{ text: "cancelled", style: "tool.cancelled" }], total, ascii));
      return result;
    }

    if (props.state === "running") {
      const preview = (props.outputPreview ?? [])
        .map((l) => oneLine(l))
        .filter(Boolean)
        .slice(-COLLAPSED_OUTPUT_ROWS);
      if (preview.length > 0) {
        result.push(
          ...resultRows(
            preview.map((l) => ({ text: clip(l), style: "text.muted" })),
            total,
            ascii,
          ),
        );
      }
      return result;
    }

    if (props.state === "succeeded") {
      const summaryStyle = props.summaryIsError ? "tool.error" : "text.muted";
      const outLines = props.output
        ? props.output.replace(/\r\n?/g, "\n").replace(/\n+$/, "").split("\n")
        : [];
      if (props.diff) {
        if (props.summary) {
          result.push(
            ...resultRows([{ text: clip(props.summary), style: summaryStyle }], total, ascii),
          );
        }
        result.push(
          ...diffViewComponent.render(
            {
              diff: props.diff,
              maxLines: expanded ? EXPANDED_MAX_ROWS : COLLAPSED_DIFF_ROWS,
              indent: [{ text: "     " }],
              hint: EXPAND_HINT,
            },
            ctx,
          ),
        );
      } else {
        const all = [
          ...(props.summary ? [{ text: props.summary, style: summaryStyle }] : []),
          ...outLines.map((text) => ({ text, style: "text.muted" })),
        ];
        const cap = expanded ? EXPANDED_MAX_ROWS : COLLAPSED_OUTPUT_ROWS;
        const shown = all.slice(0, cap).map((l) => ({ text: clip(l.text), style: l.style }));
        result.push(...resultRows(shown, total, ascii));
        if (all.length > cap) {
          result.push(...hintRows(all.length - cap, total, expanded));
        }
      }
    }

    if (props.state === "awaiting-approval" && props.showApprovalKeys) {
      result.push(truncateLine([{ text: "    " }, ...approvalKeyHints()], total));
    }

    return result;
  },
};

/** "… +N lines (ctrl+o to expand)": rows hidden by the collapsed view, counted. */
function hintRows(hidden: number, total: number, expanded = false): Line[] {
  const text = `… +${hidden} ${hidden === 1 ? "line" : "lines"}${expanded ? "" : ` ${EXPAND_HINT}`}`;
  return [truncateLine([{ text: `     ${text}`, style: "text.subtle" }], total)];
}
