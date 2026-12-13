import { getGraphemes } from "../components/utils.js";
import type { InputEvent, KeyName } from "./interface.js";

const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

/** How long an incomplete escape sequence may wait for the rest of its bytes. */
export const ESCAPE_TIMEOUT_MS = 30;

type KeyEvent = Extract<InputEvent, { type: "key" }>;

function key(name: KeyName, mods: Partial<KeyEvent> = {}): KeyEvent {
  return {
    type: "key",
    key: name,
    ctrl: false,
    alt: false,
    shift: false,
    meta: false,
    kind: "press",
    ...mods,
  };
}

/** Modifier bits of an xterm/kitty modifier parameter (value = 1 + bits). */
function modifiers(param: string | undefined): Pick<KeyEvent, "shift" | "alt" | "ctrl" | "meta"> {
  const bits = Math.max(0, Number.parseInt(param ?? "1", 10) - 1) || 0;
  return {
    shift: (bits & 1) !== 0,
    alt: (bits & 2) !== 0,
    ctrl: (bits & 4) !== 0,
    meta: (bits & 8) !== 0,
  };
}

/** SS3 (ESC O x) keys: arrows, Home and End from application cursor mode. */
const SS3_KEYS: Record<string, KeyName> = {
  A: "up",
  B: "down",
  C: "right",
  D: "left",
  H: "home",
  F: "end",
};

/** Parse result: an event (or null for a consumed sequence that means nothing), or "incomplete". */
type Parsed = { event: InputEvent | null; length: number } | "incomplete";

export interface InputDecoderOptions {
  /**
   * Receives events released by the escape timeout (a lone Esc press, or an
   * Alt+key that looked like the start of a sequence). Without it, pending
   * bytes wait for the next feed() or flush().
   */
  onTimeout?: ((events: InputEvent[]) => void) | undefined;
  escapeTimeoutMs?: number | undefined;
}

/**
 * Stateful terminal input decoder. Bytes arrive in arbitrary chunks, so it
 * keeps state between feed() calls:
 * - a bracketed paste is buffered until its end marker and emitted as one
 *   paste event, however many chunks it spans;
 * - an escape sequence cut at a chunk boundary is held until the rest
 *   arrives, or until a short timeout turns a lone ESC into the Esc key;
 * - printable text is split by grapheme, never by UTF-16 unit.
 */
export class InputDecoder {
  private pending = "";
  private paste: string | null = null;
  private endedWithCR = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly onTimeout: InputDecoderOptions["onTimeout"];
  private readonly escapeTimeoutMs: number;

  constructor(options: InputDecoderOptions = {}) {
    this.onTimeout = options.onTimeout;
    this.escapeTimeoutMs = options.escapeTimeoutMs ?? ESCAPE_TIMEOUT_MS;
  }

  feed(chunk: string | Buffer): InputEvent[] {
    let data = typeof chunk === "string" ? chunk : chunk.toString("utf8");
    this.clearTimer();
    // A CRLF split across chunks is still one Enter, not Enter + Ctrl+J.
    if (this.endedWithCR && this.paste === null && data.startsWith("\n")) data = data.slice(1);
    this.endedWithCR = data.endsWith("\r");

    // Fallback paste detection when bracketed paste is unavailable: several
    // printable characters plus an Enter that is not the last character can
    // only come from a paste, and must not submit half of it.
    if (this.paste === null && this.pending === "" && isUnbracketedPaste(data)) {
      return [{ type: "paste", text: data }];
    }

    const events = this.decode(this.pending + data, false);
    if (this.pending !== "" && this.onTimeout) {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        const released = this.decode(this.takePending(), true);
        if (released.length > 0) this.onTimeout?.(released);
      }, this.escapeTimeoutMs);
      this.timer.unref?.();
    }
    return events;
  }

  /** Releases everything buffered: pending escapes as keys, an unfinished paste as a paste. */
  flush(): InputEvent[] {
    this.clearTimer();
    const events = this.decode(this.takePending(), true);
    if (this.paste !== null) {
      events.push({ type: "paste", text: this.paste });
      this.paste = null;
    }
    return events;
  }

  /** Stops the escape timer; call when input is detached. */
  dispose(): void {
    this.clearTimer();
  }

  private takePending(): string {
    const p = this.pending;
    this.pending = "";
    return p;
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  private decode(str: string, final: boolean): InputEvent[] {
    const events: InputEvent[] = [];
    let i = 0;
    while (i < str.length) {
      // Inside a bracketed paste: buffer until the end marker.
      if (this.paste !== null) {
        const buffered = this.paste + str.slice(i);
        const end = buffered.indexOf(PASTE_END);
        if (end === -1) {
          this.paste = buffered;
          return events;
        }
        events.push({ type: "paste", text: buffered.slice(0, end) });
        this.paste = null;
        // Continue with what followed the end marker.
        str = buffered.slice(end + PASTE_END.length);
        i = 0;
        continue;
      }

      if (str.startsWith(PASTE_START, i)) {
        this.paste = "";
        i += PASTE_START.length;
        continue;
      }

      const code = str.charCodeAt(i);

      if (code === 0x1b) {
        const parsed = parseEscape(str, i, final);
        if (parsed === "incomplete") {
          this.pending = str.slice(i);
          return events;
        }
        if (parsed.event) events.push(parsed.event);
        i += parsed.length;
        continue;
      }

      if (code === 13) {
        // CRLF counts as one Enter.
        if (str.charCodeAt(i + 1) === 10) i++;
        events.push(key("enter", { text: "\n" }));
        i++;
        continue;
      }

      if (code === 10) {
        // A lone LF is Ctrl+J (and Ctrl+Enter in Windows Terminal): a newline
        // key that works where Shift+Enter is indistinguishable from Enter.
        events.push(key("enter", { shift: true, text: "\n" }));
        i++;
        continue;
      }

      if (code === 127 || code === 8) {
        events.push(key("backspace"));
        i++;
        continue;
      }

      if (code === 9) {
        events.push(key("tab"));
        i++;
        continue;
      }

      if (code >= 1 && code <= 26) {
        // Ctrl+A .. Ctrl+Z (Ctrl+C is 3, Ctrl+D is 4).
        events.push(key("char", { ctrl: true, text: String.fromCharCode(96 + code) }));
        i++;
        continue;
      }

      if (code < 32) {
        // Remaining C0 controls (NUL, FS..US) carry no key meaning here.
        i++;
        continue;
      }

      // A run of printable text, emitted one grapheme at a time.
      let end = i;
      while (end < str.length) {
        const c = str.charCodeAt(end);
        if (c < 32 || c === 127) break;
        end++;
      }
      for (const g of getGraphemes(str.slice(i, end))) {
        events.push(key("char", { text: g }));
      }
      i = end;
    }
    return events;
  }
}

function isUnbracketedPaste(data: string): boolean {
  if (data.includes("\x1b")) return false;
  const cr = data.indexOf("\r");
  if (cr === -1 || cr === data.length - 1) return false;
  let printable = 0;
  for (const ch of data) {
    if ((ch.codePointAt(0) ?? 0) >= 32) printable++;
    if (printable > 1) return true;
  }
  return false;
}

/**
 * Parses the escape sequence starting at str[i] (an ESC). Returns
 * "incomplete" when the chunk ends mid-sequence, unless `final` is set, in
 * which case a lone ESC is the Esc key and ESC + char is Alt+char.
 */
function parseEscape(str: string, i: number, final: boolean): Parsed {
  if (i + 1 >= str.length) {
    return final ? { event: key("escape"), length: 1 } : "incomplete";
  }
  const next = str[i + 1] ?? "";

  if (next === "[") {
    // CSI: parameter bytes 0x30-0x3F, intermediate bytes 0x20-0x2F, final byte 0x40-0x7E.
    let j = i + 2;
    while (j < str.length && str.charCodeAt(j) >= 0x20 && str.charCodeAt(j) <= 0x3f) j++;
    const finalCode = str.charCodeAt(j);
    if (j >= str.length) {
      return final ? altChar(next) : "incomplete";
    }
    if (finalCode < 0x40 || finalCode > 0x7e) {
      // Malformed: drop the ESC [ prefix and carry on.
      return { event: null, length: 2 };
    }
    const params = str.slice(i + 2, j);
    return { event: csiEvent(params, str[j] ?? ""), length: j + 1 - i };
  }

  if (next === "O") {
    // SS3: ESC O <char>
    if (i + 2 >= str.length) return final ? altChar(next) : "incomplete";
    const name = SS3_KEYS[str[i + 2] ?? ""] ?? null;
    return { event: name ? key(name) : null, length: 3 };
  }

  // ESC followed by a whole escape sequence: Alt + that key (e.g. ESC ESC [ A
  // is Alt+Up). A second ESC alone is Alt+Esc.
  if (next === "\x1b") {
    const inner = parseEscape(str, i + 1, final);
    if (inner === "incomplete") return "incomplete";
    const event = inner.event?.type === "key" ? { ...inner.event, alt: true } : inner.event;
    return { event, length: inner.length + 1 };
  }

  // Alt+Enter: ESC CR or ESC LF.
  if (next === "\r" || next === "\n") {
    return { event: key("enter", { alt: true, text: "\n" }), length: 2 };
  }

  // Alt + character: ESC <char> (one code point).
  const cp = str.codePointAt(i + 1) ?? 0;
  const ch = String.fromCodePoint(cp);
  return { event: key("char", { alt: true, text: ch }), length: 1 + ch.length };
}

function altChar(ch: string): { event: InputEvent; length: number } {
  return { event: key("char", { alt: true, text: ch }), length: 2 };
}

/** Maps a complete CSI sequence (parameters + final byte) to a key event. */
function csiEvent(params: string, finalByte: string): InputEvent | null {
  // SGR mouse tracking: CSI < button ; x ; y M (press/wheel) or m (release)
  if (params.startsWith("<") && (finalByte === "M" || finalByte === "m")) {
    const mParts = params.slice(1).split(";");
    const button = Number.parseInt(mParts[0] ?? "", 10);
    const x = Number.parseInt(mParts[1] ?? "", 10);
    const y = Number.parseInt(mParts[2] ?? "", 10);
    if (!Number.isFinite(button) || !Number.isFinite(x) || !Number.isFinite(y)) return null;
    if ((button & 64) !== 0) {
      return { type: "mouse", x, y, button, action: "wheel" };
    }
    return { type: "mouse", x, y, button, action: finalByte === "m" ? "up" : "down" };
  }

  const parts = params.split(";");

  if (finalByte === "u") {
    // Kitty keyboard protocol: CSI codepoint[:alternates] ; modifiers[:event] u
    const cp = Number.parseInt((parts[0] ?? "").split(":")[0] ?? "", 10);
    if (!Number.isFinite(cp)) return null;
    return codepointEvent(cp, modifiers((parts[1] ?? "").split(":")[0] || "1"));
  }

  if (finalByte === "~") {
    const first = parts[0] ?? "";
    if (first === "27" && parts.length >= 3) {
      // xterm modifyOtherKeys: CSI 27 ; modifiers ; codepoint ~
      const cp = Number.parseInt(parts[2] ?? "", 10);
      if (!Number.isFinite(cp)) return null;
      return codepointEvent(cp, modifiers(parts[1]));
    }
    if (first === "13" && parts[1] === "2") return key("enter", { shift: true, text: "\n" });
    const mods = modifiers(parts[1]);
    const name: KeyName | null =
      first === "1" || first === "7"
        ? "home"
        : first === "4" || first === "8"
          ? "end"
          : first === "3"
            ? "delete"
            : first === "2"
              ? "insert"
              : first === "5"
                ? "pageup"
                : first === "6"
                  ? "pagedown"
                  : null;
    return name ? key(name, mods) : null;
  }

  const mods = modifiers(parts.length > 1 ? parts[parts.length - 1] : "1");
  switch (finalByte) {
    case "A":
      return key("up", mods);
    case "B":
      return key("down", mods);
    case "C":
      return key("right", mods);
    case "D":
      return key("left", mods);
    case "H":
      return key("home", mods);
    case "F":
      return key("end", mods);
    case "Z":
      return key("tab", { ...mods, shift: true });
    default:
      return null;
  }
}

/** Key event for a kitty / modifyOtherKeys codepoint with modifiers. */
function codepointEvent(
  cp: number,
  mods: Pick<KeyEvent, "shift" | "alt" | "ctrl" | "meta">,
): InputEvent | null {
  const name = kittyCodepointToKey(cp);
  if (name === "enter") return key("enter", { ...mods, text: "\n" });
  if (name !== "char") return key(name, mods);
  // Unmapped functional keys live in the Unicode private use area: never insert them.
  if (cp >= 0xe000 && cp <= 0xf8ff) return null;
  const text = String.fromCodePoint(cp);
  // Ctrl+letter is reported lower-case, like the legacy control bytes.
  return key("char", { ...mods, text: mods.ctrl ? text.toLowerCase() : text });
}

function kittyCodepointToKey(cp: number): KeyName {
  switch (cp) {
    case 13:
    case 57414: // keypad Enter
      return "enter";
    case 27:
      return "escape";
    case 127:
    case 8:
      return "backspace";
    case 57376:
      return "delete";
    case 57375:
      return "insert";
    case 9:
      return "tab";
    case 57358:
      return "pageup";
    case 57359:
      return "pagedown";
    case 57352:
      return "up";
    case 57353:
      return "down";
    case 57350:
      return "left";
    case 57351:
      return "right";
    case 57354:
      return "home";
    case 57355:
      return "end";
    default:
      return "char";
  }
}

/**
 * Decodes one self-contained chunk of terminal input. Kept for callers and
 * tests that have the whole input at once; live input uses InputDecoder.
 */
export function decodeInput(data: string | Buffer): InputEvent[] {
  const decoder = new InputDecoder();
  return decoder.feed(data).concat(decoder.flush());
}
