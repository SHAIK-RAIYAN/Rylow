import { RYLOW_VERSION } from "@rylow/protocol";
import type { RenderCtx } from "../components/types.js";
import { lineWidth, truncateLine, truncateMiddle } from "../components/utils.js";
import type { Line } from "../renderer/interface.js";
import { lineToAscii } from "./ascii.js";

export interface BannerOptions {
  model?: string | undefined;
  mode?: string | undefined;
  version?: string | undefined;
  /** The small boxed banner (plain output). */
  compact?: boolean | undefined;
  /** Force the narrow (60-column) layout on or off; by default it is used below 100 columns. */
  narrow?: boolean | undefined;
}

/** Below this many columns the banner uses its narrow layout. */
export const BANNER_NARROW_BELOW = 100;
/** The narrow layout never exceeds this many columns. */
export const BANNER_NARROW_COLUMNS = 60;

const RYLOW_WORDMARK = [
  "  ██████  ██   ██ ██       ██████  ██     ██",
  "  ██   ██  ██ ██  ██      ██    ██ ██     ██",
  "  ██████    ███   ██      ██    ██ ██  █  ██",
  "  ██   ██   ███   ██      ██    ██ ██ ███ ██",
  "  ██   ██   ███   ███████  ██████   ███ ███ ",
];

const RYLOW_WORDMARK_ASCII = [
  "  #####  #   # #      ####  #   #",
  "  #   #   # #  #     #    # #   #",
  "  #####    #   #     #    # # # #",
  "  #  #     #   #     #    # ## ##",
  "  #   #    #   #####  ####  #   #",
];

/** Rows of a rounded box, each padded to one inner width so the corners and sides line up. */
function boxLines(rows: Line[], outer: number, ascii: boolean): Line[] {
  const inner = Math.max(0, outer - 4);
  const h = ascii ? "-" : "─";
  const v = ascii ? "|" : "│";
  const top: Line = [
    { text: `${ascii ? "+" : "╭"}${h.repeat(outer - 2)}${ascii ? "+" : "╮"}`, style: "border" },
  ];
  const bottom: Line = [
    { text: `${ascii ? "+" : "╰"}${h.repeat(outer - 2)}${ascii ? "+" : "╯"}`, style: "border" },
  ];
  const body = rows.map((row): Line => {
    const fitted = truncateLine(row, inner);
    const pad = Math.max(0, inner - lineWidth(fitted));
    return [
      { text: `${v} `, style: "border" },
      ...fitted,
      { text: `${" ".repeat(pad)} ${v}`, style: "border" },
    ];
  });
  const box = [top, ...body, bottom];
  return ascii ? box.map((l) => lineToAscii(l)) : box;
}

export interface WelcomeBoxOptions {
  /** Working directory, already shortened with ~ if wanted; cut in the middle when too long. */
  cwd: string;
  /** The active model; only decides which hint shows. */
  model?: string | undefined;
  /** Replaces the default hint line. */
  hint?: string | undefined;
  /** Terminal width in columns. */
  cols: number;
  /** Draw the box with + - | and plain glyphs. */
  ascii?: boolean | undefined;
}

/** The widest the welcome box gets. */
export const WELCOME_BOX_MAX_COLUMNS = 56;

/**
 * The compact startup box: a rounded frame with "Welcome to Rylow", one hint
 * line and the working directory. Never wider than `cols - 1` (so it fits 40
 * columns); the path is cut in the middle with an ellipsis.
 */
export function renderWelcomeBox(options: WelcomeBoxOptions): Line[] {
  const ascii = options.ascii === true;
  const outer = Math.max(8, Math.min(options.cols - 1, WELCOME_BOX_MAX_COLUMNS));
  const inner = outer - 4;
  const dot = ascii ? "-" : "·";
  const hints = options.hint
    ? [options.hint]
    : options.model
      ? [`/help for help ${dot} /model to switch model`, `/help ${dot} /model`]
      : [`No model yet ${dot} type /connect to add one`, `No model ${dot} /connect`];
  const hint = hints.find((h) => stringLen(h) <= inner) ?? (hints[hints.length - 1] as string);
  const label = "cwd: ";
  const cwd = truncateMiddle(options.cwd, Math.max(1, inner - label.length));
  const rows: Line[] = [
    [
      { text: ascii ? "*" : "✻", style: "accent" },
      { text: " Welcome to Rylow", style: "text" },
    ],
    [],
    [{ text: hint, style: "text.muted" }],
    [
      { text: label, style: "text.subtle" },
      { text: cwd, style: "text.muted" },
    ],
  ];
  return boxLines(rows, outer, ascii);
}

function stringLen(text: string): number {
  return lineWidth([{ text }]);
}

/**
 * Renders the big Rylow logo screen (wordmark, version, tagline, safety note).
 * Only the first-run wizard shows it; the normal startup uses `renderWelcomeBox`.
 */
export function renderLogo(options: BannerOptions = {}, ctx?: RenderCtx): Line[] {
  const version = options.version ?? RYLOW_VERSION;
  // No model configured yet: say so instead of naming one that may not exist.
  const model = options.model || "none (run /setup)";
  const mode = options.mode ?? "ask";
  const isAscii = ctx?.caps?.unicode === "ascii";

  const width = ctx?.width;
  const clip = (lines: Line[]): Line[] =>
    width === undefined ? lines : lines.map((l) => truncateLine(l, Math.max(10, width - 1)));

  if (options.compact) {
    // One inner width for all three rows, so the corners meet.
    const outer = Math.max(12, Math.min(width === undefined ? 64 : width - 1, 64));
    const sep = isAscii ? " - " : " · ";
    return boxLines(
      [
        [
          { text: "Rylow Coding Agent ", style: "accent" },
          { text: `v${version}`, style: "text.subtle" },
          { text: `${sep}model: `, style: "text.subtle" },
          { text: model, style: "accent" },
          { text: `${sep}mode: `, style: "text.subtle" },
          { text: mode, style: "status.segment.mode" },
        ],
        [
          {
            text: "Type /help to see available commands or ask a question below.",
            style: "text.subtle",
          },
        ],
      ],
      outer,
      isAscii,
    );
  }

  const wordmark = isAscii ? RYLOW_WORDMARK_ASCII : RYLOW_WORDMARK;

  // Narrow terminals get the wordmark and three short lines, none past 60 columns.
  const narrow = options.narrow ?? (width !== undefined && width < BANNER_NARROW_BELOW);
  if (narrow) {
    const cap = Math.min(BANNER_NARROW_COLUMNS, Math.max(20, (width ?? BANNER_NARROW_COLUMNS) - 1));
    // Below the wordmark width a cut-off logo is garbage: show a one-line title instead.
    const wordmarkWidth = Math.max(...wordmark.map((row) => lineWidth([{ text: row }])));
    const rows: Line[] =
      cap >= wordmarkWidth
        ? wordmark.map((row): Line => [{ text: row, style: "accent" }])
        : [
            [
              { text: isAscii ? "* " : "✻ ", style: "accent" },
              { text: "RYLOW", style: "accent" },
            ],
          ];
    rows.push([
      { text: "  Terminal AI Coding Agent", style: "text" },
      { text: ` v${version}`, style: "text.subtle" },
    ]);
    rows.push([{ text: "  Ship code faster from your terminal.", style: "text.muted" }]);
    rows.push([{ text: "  ! Rylow can read, write and run files.", style: "warning" }]);
    rows.push([
      { text: "  model ", style: "text.subtle" },
      { text: truncateMiddle(model, Math.max(8, cap - 28)), style: "accent" },
      { text: "  mode ", style: "text.subtle" },
      { text: mode, style: "status.segment.mode" },
      { text: "  /help", style: "prompt.symbol" },
    ]);
    rows.push([]);
    return rows.map((r) => truncateLine(r, cap));
  }

  const lines: Line[] = [];

  // 1. Pixelated Wordmark
  for (const row of wordmark) {
    lines.push([{ text: row, style: "accent" }]);
  }

  // 2. Tagline
  lines.push([
    { text: "  Ship code faster from your terminal", style: "text" },
    { text: " — ", style: "text.subtle" },
    { text: `Terminal AI Coding Agent v${version}`, style: "text.subtle" },
  ]);

  // 3. Safety disclaimer
  lines.push([
    { text: isAscii ? "  !  Safety:" : "  ⚠  Safety:", style: "warning" },
    {
      text: " Rylow can read, write and execute files. Review tool actions before approving.",
      style: "text.subtle",
    },
  ]);

  // 4. Status / hint
  lines.push([
    { text: isAscii ? "  *  model: " : "  ●  model: ", style: "text.subtle" },
    { text: model, style: "accent" },
    { text: isAscii ? "  |  mode: " : "  │  mode: ", style: "text.subtle" },
    { text: mode, style: "status.segment.mode" },
    { text: isAscii ? "  |  Type " : "  │  Type ", style: "text.subtle" },
    { text: "/help", style: "prompt.symbol" },
    { text: " for commands, or ask a question below.", style: "text.subtle" },
  ]);

  lines.push([]);

  // No row runs past the edge (the hint row is the longest, about 110 columns).
  return clip(lines);
}

/** Kept for older callers: the logo screen. New code uses `renderWelcomeBox` (startup) or `renderLogo` (wizard). */
export const renderBanner = renderLogo;
