import type { TerminalCaps } from "../caps/types.js";

/** Longest notification text sent to the terminal. */
export const NOTIFY_MAX_CHARS = 120;

/** Terminals that show an OSC 9 message as a desktop notification. */
function supportsOsc9(
  caps: Pick<TerminalCaps, "multiplexer" | "terminal" | "windowsConsole">,
): boolean {
  // tmux and screen drop OSC 9 unless passthrough is configured: ring the bell.
  if (caps.multiplexer) return false;
  if (caps.windowsConsole === "windows-terminal") return true;
  const name = (caps.terminal.name ?? "").toLowerCase();
  return name === "iterm.app" || name === "iterm2" || name === "wezterm" || name === "ghostty";
}

/** One short line with no control characters. */
export function sanitizeNotification(text: string): string {
  const clean = text
    // biome-ignore lint/suspicious/noControlCharactersInRegex: strip terminal control bytes
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (clean.length <= NOTIFY_MAX_CHARS) return clean;
  // Never cut a surrogate pair in half (a lone surrogate is not valid UTF-8).
  let cut = NOTIFY_MAX_CHARS - 1;
  const last = clean.charCodeAt(cut - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut -= 1;
  return `${clean.slice(0, cut)}…`;
}

/**
 * The bytes that ask for attention: OSC 9 (message) where the terminal shows
 * it, else the bell. An empty text rings the bell.
 */
export function notificationSequence(
  text: string,
  caps: Pick<TerminalCaps, "multiplexer" | "terminal" | "windowsConsole">,
): string {
  const clean = sanitizeNotification(text);
  if (clean && supportsOsc9(caps)) return `\x1b]9;${clean}\x07`;
  return "\x07";
}
