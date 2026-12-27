import { type Line, type RenderCtx, renderWelcomeBox, stringWidth } from "@rylow/tui";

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
  // One box implementation for the whole app: the theme package draws it
  // (fits 40 columns, cuts long paths in the middle, ASCII fallback).
  return renderWelcomeBox({
    cwd: where,
    model: options.hasModel ? "set" : undefined,
    cols: ctx.width,
    ascii,
  });
}

/** The big wordmark, shown only inside the first-run wizard. */
export function wizardLogo(ctx: RenderCtx): Line[] {
  const ascii = ctx.caps?.unicode === "ascii";
  const rows = ascii ? RYLOW_WORDMARK_ASCII : RYLOW_WORDMARK;
  const fits = rows.every((r) => stringWidth(r) < ctx.width);
  if (!fits) return [[{ text: "Rylow", style: "accent" }], []];
  return [...rows.map((r): Line => [{ text: r, style: "accent" }]), []];
}
