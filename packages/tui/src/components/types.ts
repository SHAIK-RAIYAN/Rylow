import type { FxState } from "../motion/fx.js";
import type { MotionProfile } from "../motion/profile.js";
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
  /** What may move and how (see resolveMotionProfile). Unset: legacy behaviour driven by reducedMotion. */
  motion?: MotionProfile | undefined;
  /** Per-render animation state (shimmer position, stall drift, scanner step, flash). */
  fx?: FxState | undefined;
}

export interface Component<P> {
  id: string;
  render(props: P, ctx: RenderCtx): Line[];
  handleInput?(ev: InputEvent, props: P, ctx?: RenderCtx): unknown;
}
