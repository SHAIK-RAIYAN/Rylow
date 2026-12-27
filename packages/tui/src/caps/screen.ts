import process from "node:process";

export type ScreenSetting = "fullscreen" | "inline";

export interface ScreenModeInput {
  /** The ui.screen setting (default fullscreen). */
  setting?: ScreenSetting | undefined;
  /** --no-alt-screen. */
  noAltScreen?: boolean | undefined;
  /** Screen reader mode is on. */
  screenReader?: boolean | undefined;
  env?: NodeJS.ProcessEnv | undefined;
}

/**
 * True under tmux control mode (`tmux -CC`, as iTerm2 integrates it): the
 * alternate screen is emulated badly there. tmux does not tell the pane, so
 * this is a hint: RYLOW_TMUX_CC=1, or TERM_PROGRAM=tmux with TMUX_CONTROL_MODE set.
 */
export function isTmuxControlMode(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.RYLOW_TMUX_CC === "1") return true;
  return env.TERM_PROGRAM === "tmux" && Boolean(env.TMUX_CONTROL_MODE) && Boolean(env.TMUX);
}

/**
 * Fullscreen or inline. Inline wins when asked for by flag or setting, and
 * automatically for screen readers and tmux control mode.
 */
export function resolveScreenMode(input: ScreenModeInput = {}): ScreenSetting {
  const env = input.env ?? process.env;
  if (input.noAltScreen) return "inline";
  if (input.setting === "inline") return "inline";
  if (input.screenReader || env.RYLOW_SCREEN_READER === "1") return "inline";
  if (isTmuxControlMode(env)) return "inline";
  return "fullscreen";
}
