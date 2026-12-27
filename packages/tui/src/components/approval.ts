import type { InputEvent, Line } from "../renderer/interface.js";
import { diffRowCount, diffViewComponent } from "./diff-view.js";
import { shortenHome } from "./header.js";
import { wrapPreserved } from "./markdown.js";
import { riskLabel } from "./tool-card.js";
import type { Component, RenderCtx } from "./types.js";
import { boxRow, boxWidthFor, stringWidth, truncateLine, truncateMiddle } from "./utils.js";

export type ApprovalDecisionChoice = "once" | "session" | "always" | "deny" | "edit";

/** Most rows of an edit's diff shown at once in the approval card (fewer on a short terminal). */
export const APPROVAL_DIFF_ROWS = 20;
/** Most rows of a long command shown at once; the rest scrolls. */
export const APPROVAL_COMMAND_ROWS = 8;
/** Environment variables listed on the card before "… +N more". */
const MAX_ENV_ROWS = 6;

export interface ApprovalCardProps {
  tool: string;
  args?: Record<string, unknown> | string | undefined;
  /** Risk tier of the call. Only used to tell dangerous actions apart; never printed as a code. */
  risk?: "R0" | "R1" | "R2" | "R3" | undefined;
  explanation?: string | undefined;
  /** Preview of the change for edit tools (unified diff). */
  diff?: string | undefined;
  /** Rows that say what will change, for tools whose arguments read badly (update_settings). */
  summary?: string[] | undefined;
  /** First visible row of the diff or of a long command (PgUp/PgDn scroll it). */
  diffOffset?: number | undefined;
  /** The option the cursor is on, 0-based (up/down move it, Enter takes it). */
  selected?: number | undefined;
  /**
   * The directory the call runs in when it names none: the workspace root.
   * A call's own `cwd` argument is shown instead, resolved against this.
   */
  cwd?: string | undefined;
  /** Home directory, so the card can say "~/proj" instead of the full path. */
  home?: string | undefined;
  sandbox?: string | undefined;
  network?: string | undefined;
}

export interface ApprovalOption {
  choice: ApprovalDecisionChoice;
  /** Label at full width, then shorter ones for narrow terminals. */
  labels: string[];
}

type Args = Record<string, unknown>;

const argsOf = (props: ApprovalCardProps): Args =>
  typeof props.args === "object" && props.args ? props.args : {};

const isCommandTool = (tool: string): boolean => tool === "shell" || tool === "run_check";

/** The command a call would run, when it is a command. */
function commandOf(props: ApprovalCardProps): string | undefined {
  if (typeof props.args === "string") return isCommandTool(props.tool) ? props.args : undefined;
  const a = argsOf(props);
  if (typeof a.command === "string") return a.command;
  if (props.tool === "run_check" && typeof a.kind === "string") return a.kind;
  return undefined;
}

/** What the card asks: "Run command?", "Edit file?", "Create file?", "Delete files?". */
export function approvalTitle(props: ApprovalCardProps): string {
  switch (props.tool) {
    case "shell":
    case "run_check":
      return "Run command?";
    case "edit_file":
      return "Edit file?";
    case "apply_patch":
      return "Edit files?";
    case "write_file":
      return "Create file?";
    case "delete_path":
      return "Delete files?";
    case "move_path":
      return "Move file?";
    case "web_fetch":
      return "Fetch web page?";
    case "web_search":
      return "Search the web?";
    case "update_settings":
      return "Change settings?";
    default: {
      const last = props.tool.split("__").pop() ?? props.tool;
      const words = last.replace(/[_-]+/g, " ").trim();
      return `Allow ${words || props.tool}?`;
    }
  }
}

/** Deleting, or anything classed as dangerous: no "don't ask again", a red warning instead. */
export function approvalIsDangerous(props: ApprovalCardProps): boolean {
  return props.risk === "R3" || props.tool === "delete_path";
}

// Every escape sequence (SGR too, so "ESC[8m" cannot hide text), C0/DEL
// control character and bidi override/isolate: none may reach the card.
const UNSAFE_TEXT =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: terminal control characters
  /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[ -~]?|[\x00-\x08\x0a-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g;

/** Card text with nothing a terminal could act on; tabs become 4 spaces. */
function safeText(text: string): string {
  return text.replace(/\t/g, "    ").replace(UNSAFE_TEXT, "");
}

function dangerWarning(props: ApprovalCardProps): string | undefined {
  if (!approvalIsDangerous(props)) return undefined;
  return props.tool === "delete_path"
    ? "This can delete data"
    : `This is ${riskLabel("R3")}: it can change or delete data`;
}

/** What "don't ask again" would cover, in words: "`npm test`", "edits", "fetches from example.com". */
function thingFor(props: ApprovalCardProps): string {
  const a = argsOf(props);
  switch (props.tool) {
    case "shell":
    case "run_check": {
      const cmd = safeText(commandOf(props) ?? "")
        .trim()
        .replace(/\s+/g, " ");
      const prefix = cmd.split(" ").slice(0, 2).join(" ");
      return prefix ? `\`${truncateMiddle(prefix, 24)}\`` : "commands";
    }
    case "edit_file":
    case "write_file":
    case "apply_patch":
      return "edits";
    case "move_path":
      return "moves";
    case "web_fetch": {
      try {
        const host = new URL(String(a.url ?? "")).host;
        return host ? `fetches from ${host}` : "fetches";
      } catch {
        return "fetches";
      }
    }
    default:
      return props.tool.split("__").pop()?.replace(/[_-]+/g, " ") ?? props.tool;
  }
}

/** The numbered choices of the card. A dangerous action is only ever "Yes" or "No". */
export function approvalOptions(props: ApprovalCardProps): ApprovalOption[] {
  const out: ApprovalOption[] = [{ choice: "once", labels: ["Yes"] }];
  // A settings change is asked every time; there is no standing approval for it.
  if (!approvalIsDangerous(props) && props.tool !== "update_settings") {
    const thing = thingFor(props);
    out.push({
      choice: "always",
      labels: [
        `Yes, don't ask again for ${thing} here`,
        `Yes, don't ask again for ${thing}`,
        "Yes, don't ask again",
      ],
    });
  }
  out.push({
    choice: "deny",
    labels: [
      "No, tell Rylow what to do instead  (esc)",
      "No, tell Rylow what to do  (esc)",
      "No  (esc)",
    ],
  });
  return out;
}

/** Rows available to a diff or command on this terminal (the card must fit above the composer). */
export function approvalDiffRows(rows?: number | undefined): number {
  if (!rows) return APPROVAL_DIFF_ROWS;
  return Math.max(4, Math.min(APPROVAL_DIFF_ROWS, rows - 14));
}

function approvalCommandRows(rows?: number | undefined): number {
  if (!rows) return APPROVAL_COMMAND_ROWS;
  return Math.max(3, Math.min(APPROVAL_COMMAND_ROWS, rows - 14));
}

function innerWidthFor(width: number | undefined): number {
  return Math.max(10, boxWidthFor(width) - 4);
}

/** The text rows naming what will run or change, wrapped (never cut) to `inner` columns. */
function subjectRows(props: ApprovalCardProps, inner: number): Line[] {
  const a = argsOf(props);
  if (props.summary && props.summary.length > 0) {
    return props.summary.flatMap((l) => wrapPreserved(safeText(l), inner, "text"));
  }
  const command = commandOf(props);
  if (command !== undefined) {
    return command.split(/\r\n|\r|\n/).flatMap((l) => wrapPreserved(safeText(l), inner, "text"));
  }
  if (typeof props.args === "string") {
    return props.args.split(/\r\n|\r|\n/).flatMap((l) => wrapPreserved(safeText(l), inner, "text"));
  }
  const path = typeof a.path === "string" ? a.path : undefined;
  if (props.tool === "move_path" && typeof a.from === "string" && typeof a.to === "string") {
    return wrapPreserved(safeText(`${a.from} → ${a.to}`), inner, "text");
  }
  if (path) return wrapPreserved(safeText(path), inner, "text");
  if (props.diff) return [];
  const text = Object.entries(a)
    .filter(([k]) => k !== "description")
    .map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : String(v)}`)
    .join(" ");
  return text ? wrapPreserved(safeText(text), inner, "text") : [];
}

/** How many rows the card's scrollable part (diff, else command) has at this width. */
export function approvalScrollRows(
  props: ApprovalCardProps,
  ctx?: Pick<RenderCtx, "width">,
): number {
  if (props.diff) return diffRowCount(props.diff);
  return subjectRows(props, innerWidthFor(ctx?.width ?? 80)).length;
}

/** The directory a shell call runs in: its own `cwd` argument resolved against the workspace root. */
function runDirOf(props: ApprovalCardProps): string | undefined {
  const base = props.cwd;
  const asked = argsOf(props).cwd;
  if (typeof asked !== "string" || !asked.trim()) return base;
  const abs = /^(?:[A-Za-z]:[\\/]|[\\/]{1,2}|~)/.test(asked);
  if (abs || !base) return asked;
  const sep = base.includes("\\") && !base.includes("/") ? "\\" : "/";
  const parts = `${base.replace(/[\\/]+$/, "")}${sep}${asked}`.split(/[\\/]+/);
  const out: string[] = [];
  for (const p of parts) {
    if (p === "." || p === "") continue;
    if (p === "..") {
      if (out.length > 1 || (out.length === 1 && !/^[A-Za-z]:$/.test(out[0] ?? ""))) out.pop();
      continue;
    }
    out.push(p);
  }
  const lead = /^[\\/]/.test(base) ? sep : "";
  return `${lead}${out.join(sep)}`;
}

function envOf(props: ApprovalCardProps): [string, string][] {
  const env = argsOf(props).env;
  if (!env || typeof env !== "object" || Array.isArray(env)) return [];
  return Object.entries(env as Record<string, unknown>)
    .filter(([, v]) => v !== undefined && v !== null && String(v) !== "")
    .map(([k, v]) => [k, String(v)]);
}

export const approvalCardComponent: Component<ApprovalCardProps> = {
  id: "approval-card",
  render(props: ApprovalCardProps, ctx: RenderCtx): Line[] {
    const ascii = ctx.caps.unicode === "ascii";
    const boxWidth = boxWidthFor(ctx.width);
    const inner = Math.max(10, boxWidth - 4);
    const [tl, tr, bl, br] = ascii ? ["+", "+", "+", "+"] : ["╭", "╮", "╰", "╯"];
    const h = ascii ? "-" : "─";
    const v = ascii ? "|" : "│";
    const row = (content: Line): Line => boxRow(content, inner, v);

    // ╭─ Run command? ───────────────────╮ spans exactly boxWidth columns.
    const title = truncateMiddle(approvalTitle(props), Math.max(4, boxWidth - 6));
    const fill = Math.max(0, boxWidth - 5 - stringWidth(title));
    const result: Line[] = [
      [
        { text: `${tl}${h} `, style: "border" },
        { text: title, style: "tool.name" },
        { text: ` ${h.repeat(fill)}${tr}`, style: "border" },
      ],
    ];

    const offset = Math.max(0, props.diffOffset ?? 0);

    // What will run or change: the whole command, wrapped; a long one scrolls.
    if (!props.diff || commandOf(props) !== undefined) {
      const rows = subjectRows(props, inner);
      const max = approvalCommandRows(ctx.rows);
      const start = Math.min(offset, Math.max(0, rows.length - max));
      for (const r of rows.slice(start, start + max)) result.push(row(r));
      if (rows.length > max) {
        const last = Math.min(rows.length, start + max);
        result.push(
          row([
            {
              text: `lines ${start + 1}-${last} of ${rows.length}  PgUp/PgDn to scroll`,
              style: "text.subtle",
            },
          ]),
        );
      }
    } else {
      for (const r of subjectRows(props, inner)) result.push(row(r));
    }

    if (isCommandTool(props.tool)) {
      const dir = runDirOf(props);
      if (dir) {
        // The `cwd` argument comes from the model: it is cleaned like the command.
        result.push(
          row([{ text: `in ${safeText(shortenHome(dir, props.home))}`, style: "text.subtle" }]),
        );
      }
      const env = envOf(props);
      for (const [k, val] of env.slice(0, MAX_ENV_ROWS)) {
        for (const [i, r] of wrapPreserved(
          safeText(`${k}=${val}`),
          Math.max(4, inner - 4),
          "text.muted",
        ).entries()) {
          result.push(row([{ text: i === 0 ? "env " : "    ", style: "text.subtle" }, ...r]));
        }
      }
      if (env.length > MAX_ENV_ROWS) {
        const more = env.length - MAX_ENV_ROWS;
        result.push(
          row([
            {
              text: `… +${more} more environment ${more === 1 ? "variable" : "variables"}`,
              style: "text.subtle",
            },
          ]),
        );
      }
    }

    const danger = dangerWarning(props);
    if (danger) result.push(row([{ text: danger, style: "error" }]));

    const a = argsOf(props);
    const why =
      props.explanation ?? (typeof a.description === "string" ? a.description : undefined);
    if (why) {
      // `description` comes from the model: no escape (ESC[8m hides text) may reach the card.
      result.push(row([{ text: safeText(why.replace(/\s+/g, " ")).trim(), style: "text.muted" }]));
    }
    const facts = [
      props.sandbox ? `sandbox: ${props.sandbox}` : "",
      props.network ? `network: ${props.network}` : "",
    ].filter(Boolean);
    if (facts.length > 0) result.push(row([{ text: facts.join("   "), style: "text.subtle" }]));

    if (props.diff) {
      const total = diffRowCount(props.diff);
      const maxRows = approvalDiffRows(ctx.rows);
      const start = Math.min(offset, Math.max(0, total - 1));
      const rows = diffViewComponent.render(
        { diff: props.diff, maxLines: maxRows, offset: start, width: inner },
        ctx,
      );
      for (const r of rows) result.push(boxRow(r, inner, v));
      if (total > maxRows) {
        const last = Math.min(total, start + maxRows);
        result.push(
          row([
            {
              text: `rows ${start + 1}-${last} of ${total}  PgUp/PgDn to scroll`,
              style: "text.subtle",
            },
          ]),
        );
      }
    }

    // The choices.
    result.push(row([]));
    const options = approvalOptions(props);
    const selected = Math.min(Math.max(0, props.selected ?? 0), options.length - 1);
    const pointer = ascii ? ">" : "❯";
    options.forEach((opt, i) => {
      const lead = `${i === selected ? pointer : " "} ${i + 1}. `;
      const room = inner - stringWidth(lead);
      const label =
        opt.labels.find((l) => stringWidth(l) <= room) ??
        truncateLine([{ text: opt.labels[opt.labels.length - 1] ?? "" }], room)[0]?.text ??
        "";
      const style = i === selected ? "accent" : opt.choice === "deny" ? "text.muted" : "text";
      result.push(row([{ text: `${lead}${label}`, style }]));
    });

    result.push([{ text: `${bl}${h.repeat(Math.max(0, boxWidth - 2))}${br}`, style: "border" }]);
    return result;
  },

  /**
   * Keys of the card. Returns the decision, or null while the user is still
   * choosing. Up/Down move `props.selected`, PgUp/PgDn scroll `props.diffOffset`
   * (both are written to `props`, so keep one props object for the whole prompt).
   * Digits pick an option, y approves once, n denies, Esc denies this action.
   * A key with Ctrl, Alt or Meta held never decides anything.
   */
  handleInput(
    ev: InputEvent,
    props: ApprovalCardProps,
    ctx?: RenderCtx,
  ): ApprovalDecisionChoice | null {
    if (ev.type !== "key" || ev.kind === "release" || ev.kind === "repeat") return null;
    if (ev.ctrl || ev.alt || ev.meta) return null;
    const options = approvalOptions(props);
    const selected = Math.min(Math.max(0, props.selected ?? 0), options.length - 1);

    switch (ev.key) {
      case "escape":
        return "deny";
      case "enter":
        return options[selected]?.choice ?? null;
      case "up":
        props.selected = (selected - 1 + options.length) % options.length;
        return null;
      case "down":
        props.selected = (selected + 1) % options.length;
        return null;
      case "pageup":
      case "pagedown": {
        const total = approvalScrollRows(props, ctx);
        const page = props.diff ? approvalDiffRows(ctx?.rows) : approvalCommandRows(ctx?.rows);
        const max = Math.max(0, total - page);
        const dir = ev.key === "pagedown" ? 1 : -1;
        props.diffOffset = Math.min(max, Math.max(0, (props.diffOffset ?? 0) + dir * page));
        return null;
      }
      case "char": {
        const t = ev.text;
        if (!t) return null;
        if (/^[1-9]$/.test(t)) return options[Number(t) - 1]?.choice ?? null;
        if (t === "y" || t === "Y") return "once";
        if (t === "n" || t === "N") return "deny";
        return null;
      }
      default:
        return null;
    }
  },
};
