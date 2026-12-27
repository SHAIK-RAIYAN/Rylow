import { type Line, lineWidth, type RenderCtx, stringWidth, truncateLine } from "@rylow/tui";

export interface WelcomeOptions {
  /** Working folder, already shortened (`~/proj`). */
  cwd: string;
  branch?: string | undefined;
  /** False when no model is configured: the box then points at /setup. */
  hasModel: boolean;
}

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
 * The one welcome box committed at start-up. It names neither the version nor a
 * safety warning (the version lives in /status and --version). Plain output
 * (screen readers, no box drawing) gets one line instead of a box.
 */
export function welcomeBox(options: WelcomeOptions, ctx: RenderCtx, plain = false): Line[] {
  const ascii = ctx.caps?.unicode === "ascii";
  const where = options.branch ? `${options.cwd} · ${options.branch}` : options.cwd;
  const hint = options.hasModel
    ? "/help for help · /model to switch model"
    : "No model yet · type /setup to choose one";
  if (plain) {
    return [
      [
        { text: "Welcome to Rylow. ", style: "text" },
        { text: `${hint}. cwd: ${where}`, style: "text.subtle" },
      ],
    ];
  }
  const star = ascii ? "*" : "✻";
  const rows: Line[] = [
    [
      { text: `${star} `, style: "accent" },
      { text: "Welcome to ", style: "text" },
      { text: "Rylow", style: "accent" },
    ],
    [],
    [{ text: `  ${hint}`, style: options.hasModel ? "text.subtle" : "status.segment.ctx.warn" }],
    [{ text: `  cwd: ${where}`, style: "text.subtle" }],
  ];
  const limit = Math.max(20, ctx.width - 1);
  const inner = Math.min(limit - 4, Math.max(40, ...rows.map((r) => lineWidth(r))));
  const h = ascii ? "-" : "─";
  const v = ascii ? "|" : "│";
  const tl = ascii ? "+" : "╭";
  const tr = ascii ? "+" : "╮";
  const bl = ascii ? "+" : "╰";
  const br = ascii ? "+" : "╯";
  const out: Line[] = [[{ text: `${tl}${h.repeat(inner + 2)}${tr}`, style: "border" }]];
  for (const row of rows) {
    const fit = truncateLine(row, inner);
    const pad = " ".repeat(Math.max(0, inner - lineWidth(fit)));
    out.push([
      { text: `${v} `, style: "border" },
      ...fit,
      { text: `${pad} ${v}`, style: "border" },
    ]);
  }
  out.push([{ text: `${bl}${h.repeat(inner + 2)}${br}`, style: "border" }]);
  return out;
}

/** The big wordmark, shown only inside the first-run wizard. */
export function wizardLogo(ctx: RenderCtx): Line[] {
  const ascii = ctx.caps?.unicode === "ascii";
  const rows = ascii ? RYLOW_WORDMARK_ASCII : RYLOW_WORDMARK;
  const fits = rows.every((r) => stringWidth(r) < ctx.width);
  if (!fits) return [[{ text: "Rylow", style: "accent" }], []];
  return [...rows.map((r): Line => [{ text: r, style: "accent" }]), []];
}
