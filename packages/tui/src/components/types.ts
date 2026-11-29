import type { InputEvent, Line, RendererCaps } from "../renderer/interface.js";
import type { Theme } from "../theme/tokens.js";

export interface RenderCtx {
  width: number;
  rows?: number | undefined;
  theme: Theme;
  caps: RendererCaps;
  density?: "compact" | "normal" | undefined;
  reducedMotion?: boolean | undefined;
  now?: number | undefined;
}

export interface Component<P> {
  id: string;
  render(props: P, ctx: RenderCtx): Line[];
  handleInput?(ev: InputEvent, props: P): unknown;
}
