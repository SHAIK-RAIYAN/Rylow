import { RYLOW_VERSION } from "@rylow/protocol";
import type { RenderCtx } from "../components/types.js";
import type { Line } from "../renderer/interface.js";

export interface BannerOptions {
  model?: string | undefined;
  mode?: string | undefined;
  version?: string | undefined;
  compact?: boolean | undefined;
}

const RYLOW_WORDMARK = [
  " ██████╗ ██╗   ██╗██╗      ██████╗ ██╗    ██╗",
  " ██╔══██╗╚██╗ ██╔╝██║     ██╔═══██╗██║    ██║",
  " ██████╔╝ ╚████╔╝ ██║     ██║   ██║██║ █╗ ██║",
  " ██╔══██╗  ╚██╔╝  ██║     ██║   ██║██║███╗██║",
  " ██║  ██║   ██║   ███████╗╚██████╔╝╚███╔███╔╝",
  " ╚═╝  ╚═╝   ╚═╝   ╚══════╝ ╚═════╝  ╚══╝╚══╝ ",
];

/**
 * Renders the Rylow startup banner with ASCII wordmark, version, tagline,
 * and safety disclaimer.
 */
export function renderBanner(options: BannerOptions = {}, ctx?: RenderCtx): Line[] {
  const version = options.version ?? RYLOW_VERSION;
  const model = options.model ?? "openai/gpt-4o";
  const mode = options.mode ?? "ask";
  const isAscii = ctx?.caps?.unicode === "ascii";

  if (options.compact) {
    return [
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
    ];
  }

  const lines: Line[] = [];

  // 1. ASCII Wordmark
  for (const row of RYLOW_WORDMARK) {
    lines.push([{ text: row, style: "accent" }]);
  }

  // 2. Tagline
  lines.push([
    { text: "  Fast · Beautiful · Resilient", style: "text" },
    { text: " — ", style: "text.subtle" },
    { text: `Terminal AI Coding Agent v${version}`, style: "text.subtle" },
  ]);

  // 3. Safety disclaimer
  lines.push([
    { text: "  ⚠  Safety:", style: "warning" },
    {
      text: " Rylow can read, write and execute files. Review tool actions before approving.",
      style: "text.subtle",
    },
  ]);

  // 4. Status / hint
  lines.push([
    { text: "  ●  model: ", style: "text.subtle" },
    { text: model, style: "accent" },
    { text: "  │  mode: ", style: "text.subtle" },
    { text: mode, style: "status.segment.mode" },
    { text: "  │  Type ", style: "text.subtle" },
    { text: "/help", style: "prompt.symbol" },
    { text: " for commands, or ask a question below.", style: "text.subtle" },
  ]);

  lines.push([]);

  return lines;
}
