import process from "node:process";
import { detectCaps } from "./detect.js";
import type { BackgroundColor, ProbeOptions, ProbeResult, TerminalCaps } from "./types.js";

/** How long to wait for the probe replies on a local terminal. */
export const PROBE_TIMEOUT_LOCAL_MS = 150;
/** Same over SSH, where the round trip is slower. */
export const PROBE_TIMEOUT_REMOTE_MS = 1000;

/**
 * Parses OSC 11 background color response (e.g. "\x1b]11;rgb:1e1e/1e1e/1e1e\x07" or "\x1b]11;rgb:00/00/00\x1b\\")
 */
export function parseOsc11(response: string): BackgroundColor | undefined {
  const match = response.match(/\]11;rgb:([0-9a-fA-F]+)\/([0-9a-fA-F]+)\/([0-9a-fA-F]+)/);
  if (!match) return undefined;

  // X11 colors give 1 to 4 hex digits per channel; scale each to 0-255.
  const parseComponent = (hex: string): number => {
    if (hex.length > 4) return 0;
    return Math.round((Number.parseInt(hex, 16) / (16 ** hex.length - 1)) * 255);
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
 * The one batched query. Order matters: DA1 (CSI c) goes last because every
 * terminal answers it, and answers in order, so its reply says "no more
 * replies are coming".
 *  - DECRQM ?2026  synchronized output
 *  - DECRQM ?2027  grapheme clusters
 *  - CSI ? u       kitty keyboard flags
 *  - CSI > 0 q     XTVERSION (terminal name and version)
 *  - OSC 11 ?      background color
 *  - CSI c         DA1 sentinel
 */
export const PROBE_QUERY = "\x1b[?2026$p\x1b[?2027$p\x1b[?u\x1b[>0q\x1b]11;?\x07\x1b[c";

/** True when a probe is worth sending: a real terminal that can answer, not GNU screen or a dumb terminal. */
export function shouldProbe(caps: TerminalCaps, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!caps.isTTY) return false;
  if (env.TERM === "dumb") return false;
  // GNU screen swallows or prints unknown queries.
  if (caps.multiplexer === "screen") return false;
  return true;
}

/** Probe time limit: 150 ms locally, 1 s over SSH. */
export function probeTimeoutMs(caps: Pick<TerminalCaps, "remote">): number {
  return caps.remote ? PROBE_TIMEOUT_REMOTE_MS : PROBE_TIMEOUT_LOCAL_MS;
}

/** Longest escape sequence the parser will hold waiting for its end. */
const MAX_HELD = 4096;

function decrqmSupported(state: number): boolean {
  // 1 set, 2 reset, 3 permanently set: the terminal knows the mode. 0 and 4 do not support it.
  return state === 1 || state === 2 || state === 3;
}

/** Splits "name version" / "name(version)" from an XTVERSION reply. */
function parseXtVersion(text: string): { name: string; version?: string } | undefined {
  const t = text.trim();
  if (!t) return undefined;
  const paren = t.match(/^([^(]+)\(([^)]*)\)$/);
  if (paren) {
    const version = paren[2];
    return version ? { name: (paren[1] ?? "").trim(), version } : { name: (paren[1] ?? "").trim() };
  }
  const space = t.indexOf(" ");
  if (space > 0) {
    const version = t.slice(space + 1).trim();
    return version ? { name: t.slice(0, space), version } : { name: t.slice(0, space) };
  }
  return { name: t };
}

/**
 * Incremental reader of the probe replies. Feed it every stdin chunk while the
 * probe is open: it removes the replies and hands back everything else (the
 * user's own keystrokes) so no reply ever reaches the composer. A reply cut
 * across chunks is held until the rest arrives; flush() releases whatever is
 * still held.
 */
export class ProbeParser {
  readonly result: ProbeResult = { complete: false, timedOut: false };
  private held = "";

  get done(): boolean {
    return this.result.complete || this.result.timedOut;
  }

  feed(chunk: string): string {
    const data = this.held + chunk;
    this.held = "";
    let out = "";
    let i = 0;
    while (i < data.length) {
      const esc = data.indexOf("\x1b", i);
      if (esc === -1) {
        out += data.slice(i);
        break;
      }
      out += data.slice(i, esc);
      if (esc + 1 >= data.length) {
        this.held = data.slice(esc);
        break;
      }
      const next = data[esc + 1];
      if (next === "[") {
        let j = esc + 2;
        while (j < data.length && data.charCodeAt(j) >= 0x20 && data.charCodeAt(j) <= 0x3f) j++;
        if (j >= data.length) {
          if (data.length - esc < 64) this.held = data.slice(esc);
          else out += data.slice(esc);
          break;
        }
        const finalCode = data.charCodeAt(j);
        if (finalCode < 0x40 || finalCode > 0x7e) {
          out += data.slice(esc, esc + 2);
          i = esc + 2;
          continue;
        }
        const seq = data.slice(esc, j + 1);
        if (!this.consumeCsi(seq.slice(2, -1), seq.slice(-1))) out += seq;
        i = j + 1;
        continue;
      }
      if (next === "]" || next === "P") {
        const isOsc = next === "]";
        let end = -1;
        let termLen = 0;
        for (let j = esc + 2; j < data.length; j++) {
          const c = data.charCodeAt(j);
          if (isOsc && c === 7) {
            end = j;
            termLen = 1;
            break;
          }
          if (c === 0x1b && data[j + 1] === "\\") {
            end = j;
            termLen = 2;
            break;
          }
        }
        if (end === -1) {
          if (data.length - esc < MAX_HELD) this.held = data.slice(esc);
          else out += data.slice(esc);
          break;
        }
        const body = data.slice(esc + 2, end);
        const seq = data.slice(esc, end + termLen);
        if (!this.consumeString(isOsc, body)) out += seq;
        i = end + termLen;
        continue;
      }
      out += "\x1b";
      i = esc + 1;
    }
    return out;
  }

  /** Releases held bytes (a reply that never finished), to be treated as ordinary input. */
  flush(): string {
    const h = this.held;
    this.held = "";
    return h;
  }

  /** Marks the probe closed by its time limit. */
  timeout(): void {
    if (!this.result.complete) this.result.timedOut = true;
  }

  private consumeCsi(params: string, final: string): boolean {
    const r = this.result;
    if (!params.startsWith("?")) return false;
    if (final === "y" && params.endsWith("$")) {
      // DECRQM reply: CSI ? mode ; state $ y
      const m = params.match(/^\?(\d+);(\d+)\$$/);
      if (!m) return true;
      const supported = decrqmSupported(Number(m[2]));
      if (m[1] === "2026") r.synchronizedOutput = supported;
      else if (m[1] === "2027") r.graphemeClusters = supported;
      return true;
    }
    if (final === "u" && /^\?\d*$/.test(params)) {
      r.kittyKeyboard = true;
      return true;
    }
    if (final === "c") {
      // DA1: the sentinel. Everything that was going to reply has replied.
      r.complete = true;
      return true;
    }
    return false;
  }

  private consumeString(isOsc: boolean, body: string): boolean {
    const r = this.result;
    if (isOsc) {
      if (!body.startsWith("11;")) return false;
      const bg = parseOsc11(`]${body}`);
      if (bg) r.background = bg;
      return true;
    }
    if (body.startsWith(">|")) {
      const ver = parseXtVersion(body.slice(2));
      if (ver) r.terminal = ver;
      return true;
    }
    return false;
  }
}

/**
 * Folds probe replies into env-detected capabilities. A missing reply never
 * lowers a capability: the environment guess stands.
 */
export function applyProbeResult(base: TerminalCaps, r: ProbeResult): TerminalCaps {
  const caps: TerminalCaps = { ...base };
  if (r.kittyKeyboard === true) caps.kittyKeyboard = true;
  if (r.synchronizedOutput !== undefined) caps.synchronizedOutput = r.synchronizedOutput;
  if (r.graphemeClusters !== undefined) caps.graphemeClusters = r.graphemeClusters;
  if (r.background) caps.background = r.background;
  if (r.terminal) {
    caps.terminal = { name: r.terminal.name, version: r.terminal.version, source: "XTVERSION" };
  }
  return caps;
}

/**
 * Actively probes terminal capabilities via ANSI queries on streams. This
 * awaits the replies, so it suits one-shot commands (`rylow doctor`); the
 * interactive renderer runs the same probe in the background instead.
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

  const timeoutMs = options.timeoutMs ?? probeTimeoutMs(baseCaps);
  // Replies must not be echoed to the screen (raw mode) and the probe must
  // leave stdin as it found it: a flowing stdin keeps the process alive, so a
  // command like `rylow doctor` would never exit.
  const stream = input as NodeJS.ReadableStream & {
    setRawMode?: (mode: boolean) => unknown;
    isRaw?: boolean;
    readableFlowing?: boolean | null;
  };
  const wasFlowing = stream.readableFlowing === true;
  const wasRaw = stream.isRaw === true;
  let rawChanged = false;
  if (typeof stream.setRawMode === "function" && !wasRaw) {
    try {
      stream.setRawMode(true);
      rawChanged = true;
    } catch {
      // not a real TTY
    }
  }

  return new Promise<TerminalCaps>((resolve) => {
    let resolved = false;
    const parser = new ProbeParser();

    const cleanup = () => {
      clearTimeout(timer);
      input.removeListener("data", onData);
      if (rawChanged) {
        try {
          stream.setRawMode?.(false);
        } catch {
          // stream closed
        }
      }
      if (!wasFlowing) {
        try {
          input.pause();
        } catch {
          // stream closed
        }
      }
    };

    const finish = () => {
      if (resolved) return;
      resolved = true;
      parser.timeout();
      cleanup();
      resolve(applyProbeResult(baseCaps, parser.result));
    };

    const timer = setTimeout(finish, timeoutMs);

    const onData = (chunk: Buffer | string) => {
      parser.feed(typeof chunk === "string" ? chunk : chunk.toString("utf-8"));
      if (parser.result.complete) finish();
    };

    input.on("data", onData);
    if (!wasFlowing) {
      try {
        input.resume();
      } catch {
        // stream closed
      }
    }

    try {
      output.write(PROBE_QUERY);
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
