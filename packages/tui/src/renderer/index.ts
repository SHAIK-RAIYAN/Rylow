import type { TerminalCaps } from "../caps/types.js";
import { PiTuiRenderer } from "./adapter-pitui.js";
import { PlainRenderer } from "./adapter-plain.js";
import type { Renderer, RendererOptions } from "./interface.js";

export * from "./adapter-pitui.js";
export * from "./adapter-plain.js";
export * from "./input.js";
export * from "./interface.js";

export type RendererKind = "auto" | "pi-tui" | "plain";

export interface CreateRendererOptions extends RendererOptions {
  kind?: RendererKind | undefined;
}

/**
 * Creates the appropriate renderer instance based on terminal capabilities and options
 */
export function createRenderer(caps: TerminalCaps, options: CreateRendererOptions = {}): Renderer {
  const kind = options.kind ?? "auto";

  if (kind === "plain" || !caps.isTTY) {
    return new PlainRenderer(caps, options);
  }

  return new PiTuiRenderer(caps, options);
}
