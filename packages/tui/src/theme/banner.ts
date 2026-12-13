import { RYLOW_VERSION } from "@rylow/protocol";
import type { RenderCtx } from "../components/types.js";
import { truncateLine, truncateMiddle } from "../components/utils.js";
import type { Line } from "../renderer/interface.js";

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

/**
 * Renders the Rylow startup banner with ASCII wordmark, version, tagline,
 * and safety disclaimer.
 */
export function renderBanner(options: BannerOptions = {}, ctx?: RenderCtx): Line[] {
  const version = options.version ?? RYLOW_VERSION;
  // No model configured yet: say so instead of naming one that may not exist.
  const model = options.model || "none (run /setup)";
  const mode = options.mode ?? "ask";
  const isAscii = ctx?.caps?.unicode === "ascii";

  const width = ctx?.width;
  const clip = (lines: Line[]): Line[] =>
    width === undefined ? lines : lines.map((l) => truncateLine(l, Math.max(10, width - 1)));

  if (options.compact) {
    return clip([
      [
        { text: isAscii ? "+- Rylow Coding Agent " : "╭─ Rylow Coding Agent ", style: "border" },
        { text: `v${version}`, style: "text.subtle" },
        { text: " · model: ", style: "border" },
        { text: model, style: "accent" },
        { text: " · mode: ", style: "border" },
        { text: mode, style: "status.segment.mode" },
        { text: isAscii ? " -+" : " ─╮", style: "border" },
      ],
      [
        {
          text: isAscii
            ? "| Type /help to see available commands or ask a question below."
            : "│ Type /help to see available commands or ask a question below.",
          style: "text.subtle",
        },
      ],
      [
        {
          text: isAscii
            ? "+--------------------------------------------------------------+"
            : "╰──────────────────────────────────────────────────────────────╯",
          style: "border",
        },
      ],
    ]);
  }

  const wordmark = isAscii ? RYLOW_WORDMARK_ASCII : RYLOW_WORDMARK;

  // Narrow terminals get the wordmark and three short lines, none past 60 columns.
  const narrow = options.narrow ?? (width !== undefined && width < BANNER_NARROW_BELOW);
  if (narrow) {
    const cap = Math.min(BANNER_NARROW_COLUMNS, Math.max(20, (width ?? BANNER_NARROW_COLUMNS) - 1));
    const rows: Line[] = wordmark.map((row): Line => [{ text: row, style: "accent" }]);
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
