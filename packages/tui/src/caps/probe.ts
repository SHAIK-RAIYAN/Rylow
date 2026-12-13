import process from "node:process";
import { detectCaps } from "./detect.js";
import type { BackgroundColor, ProbeOptions, TerminalCaps } from "./types.js";

/**
 * Parses OSC 11 background color response (e.g. "\x1b]11;rgb:1e1e/1e1e/1e1e\x07" or "\x1b]11;rgb:00/00/00\x1b\\")
 */
export function parseOsc11(response: string): BackgroundColor | undefined {
  const match = response.match(/\]11;rgb:([0-9a-fA-F]+)\/([0-9a-fA-F]+)\/([0-9a-fA-F]+)/);
  if (!match) return undefined;

  const parseComponent = (hex: string): number => {
    if (hex.length === 4) {
      // 16-bit per channel -> 8-bit
      return Math.floor(Number.parseInt(hex, 16) / 257);
    }
    if (hex.length === 2) {
      return Number.parseInt(hex, 16);
    }
    return 0;
  };

  const r = parseComponent(match[1] ?? "00");
  const g = parseComponent(match[2] ?? "00");
  const b = parseComponent(match[3] ?? "00");

  return { r, g, b, source: "osc11" };
}

/**
 * Terminal background from COLORFGBG ("fg;bg", set by rxvt, Konsole and some
 * others): ANSI color 0-6 and 8 are dark, 7 and 9-15 are light.
 */
export function backgroundFromEnv(env: NodeJS.ProcessEnv): BackgroundColor | undefined {
  const raw = env.COLORFGBG;
  if (!raw) return undefined;
  const idx = Number.parseInt(raw.split(";").pop() ?? "", 10);
  if (!Number.isInteger(idx) || idx < 0 || idx > 15) return undefined;
  const light = idx === 7 || idx >= 9;
  return light
    ? { r: 245, g: 245, b: 245, source: "COLORFGBG" }
    : { r: 20, g: 20, b: 20, source: "COLORFGBG" };
}

/**
 * Actively probes terminal capabilities via ANSI queries on streams
 */
export async function probeTerminal(
  input: NodeJS.ReadableStream | undefined,
  output: NodeJS.WritableStream | undefined,
  env: NodeJS.ProcessEnv = process.env,
  options: ProbeOptions = {},
): Promise<TerminalCaps> {
  const baseCaps = detectCaps(env, options);

  // If not TTY or probing is skipped, return env heuristics
  if (!baseCaps.isTTY || options.skipProbe || !input || !output) {
    return baseCaps;
  }

  const timeoutMs = options.timeoutMs ?? 150;

  return new Promise<TerminalCaps>((resolve) => {
    let resolved = false;
    let buffer = "";

    const finish = () => {
      if (resolved) return;
      resolved = true;
      cleanup();

      // Parse collected buffer
      const caps = { ...baseCaps };

      // 1. Kitty keyboard protocol: \x1b[?<flags>u
      // biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escape matching
      if (/\x1b\[\?[0-9]+u/.test(buffer)) {
        caps.kittyKeyboard = true;
      }

      // 2. Synchronized output (DECRQM 2026): \x1b[?2026;[12]$y
      // biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escape matching
      if (/\x1b\[\?2026;[12]\$y/.test(buffer)) {
        caps.synchronizedOutput = true;
      }

      // 3. OSC 11 background
      const bg = parseOsc11(buffer);
      if (bg) {
        caps.background = bg;
      }

      resolve(caps);
    };

    const timer = setTimeout(finish, timeoutMs);

    const onData = (chunk: Buffer | string) => {
      buffer += typeof chunk === "string" ? chunk : chunk.toString("utf-8");
      // DA1 reply sentinel: \x1b[?...c
      // biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escape matching
      if (/\x1b\[\?[0-9;]*c/.test(buffer)) {
        clearTimeout(timer);
        finish();
      }
    };

    const cleanup = () => {
      clearTimeout(timer);
      input.removeListener("data", onData);
    };

    input.on("data", onData);

    try {
      // Batched probe sequences with DA1 last
      // 1. CSI ? u (kitty keyboard query)
      // 2. OSC 11 ? \x07 (background query)
      // 3. CSI ? 2026 $ p (synchronized output DECRQM query)
      // 4. CSI c (DA1 query sentinel)
      output.write("\x1b[?u\x1b]11;?\x07\x1b[?2026$p\x1b[c");
    } catch {
      finish();
    }
  });
}

/**
 * Standard probeCaps function running against stdin and stdout
 */
export async function probeCaps(
  env: NodeJS.ProcessEnv = process.env,
  options: ProbeOptions = {},
): Promise<TerminalCaps> {
  return probeTerminal(process.stdin, process.stdout, env, options);
}
