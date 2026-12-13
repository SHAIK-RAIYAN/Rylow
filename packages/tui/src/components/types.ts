import type { InputEvent, Line, RendererCaps } from "../renderer/interface.js";
import type { Theme } from "../theme/tokens.js";

export interface RenderCtx {
  width: number;
  /** Terminal height in rows, when known. Used to keep the live region on screen. */
  rows?: number | undefined;
  theme: Theme;
  caps: RendererCaps;
  density?: "compact" | "normal" | undefined;
  reducedMotion?: boolean | undefined;
  now?: number | undefined;
  /** Animation frame counter; bumped by the app ticker while work is in progress. */
  tick?: number | undefined;
}

export interface Component<P> {
  id: string;
  render(props: P, ctx: RenderCtx): Line[];
  handleInput?(ev: InputEvent, props: P, ctx?: RenderCtx): unknown;
}
