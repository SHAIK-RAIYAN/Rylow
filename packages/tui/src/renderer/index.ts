import type { TerminalCaps } from "../caps/types.js";
import { PiTuiRenderer } from "./adapter-pitui.js";
import { PlainRenderer } from "./adapter-plain.js";
import type { Renderer, RendererOptions } from "./interface.js";

export * from "./adapter-pitui.js";
export * from "./adapter-plain.js";
export * from "./history-blocks.js";
export * from "./input.js";
export * from "./interface.js";
export * from "./notify.js";

export type RendererKind = "auto" | "pi-tui" | "plain";

export interface CreateRendererOptions extends RendererOptions {
  kind?: RendererKind | undefined;
}

/**
 * Creates the appropriate renderer instance based on terminal capabilities and options
 */
export function createRenderer(caps: TerminalCaps, options: CreateRendererOptions = {}): Renderer {
  const isScreenReader = options.screenReader === true || process.env.RYLOW_SCREEN_READER === "1";
  const kind = options.kind ?? "auto";
  // A dumb terminal cannot move the cursor or switch screens, even on a TTY.
  const dumb = (options.env ?? process.env).TERM === "dumb";

  if (kind === "plain" || isScreenReader || dumb || !caps.isTTY) {
    return new PlainRenderer(caps, { ...options, screenReader: isScreenReader });
  }

  return new PiTuiRenderer(caps, options);
}
