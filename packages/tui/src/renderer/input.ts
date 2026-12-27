import { StringDecoder } from "node:string_decoder";
import { getGraphemes } from "../components/utils.js";
import type { InputEvent, KeyName } from "./interface.js";

const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

/** How long an incomplete escape sequence may wait for the rest of its bytes. */
export const ESCAPE_TIMEOUT_MS = 50;
/** Same, over SSH or another slow link where one sequence can arrive in two packets. */
export const REMOTE_ESCAPE_TIMEOUT_MS = 100;
/** A bracketed paste that has not ended this long after its last chunk is flushed as a paste. */
export const PASTE_TIMEOUT_MS = 1500;
/** A bracketed paste larger than this is flushed in pieces. */
export const PASTE_MAX_CHARS = 16 * 1024 * 1024;
/** A LF this soon after a CR-terminated chunk is the second half of a CRLF. */
const CRLF_WINDOW_MS = 10;
/** Chunks this soon after an unbracketed paste are more of the same paste. */
const PASTE_COALESCE_MS = 25;
/** An OSC/DCS reply longer than this without a terminator is dropped. */
const MAX_STRING_SEQUENCE = 4096;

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
  /** Idle time after which an unfinished bracketed paste is flushed (default 1500 ms). */
  pasteTimeoutMs?: number | undefined;
  /** Clock for the CRLF and paste-coalescing windows (default Date.now). */
  now?: (() => number) | undefined;
  /**
   * Treat 0x08 as Ctrl+Backspace. Only Windows Terminal and VS Code send it
   * that way; other terminals send 0x08 for plain Backspace.
   */
  ctrlBackspace?: boolean | undefined;
  /**
   * Cooked-mode input (line-based fallback): the terminal already did line
   * editing and echo and ends lines with LF, so every LF is Enter.
   */
  lineMode?: boolean | undefined;
  /** Report CSI I / CSI O as focus events (only after asking the terminal for ?1004). */
  focusEvents?: boolean | undefined;
}

interface PasteBuffer {
  parts: string[];
  length: number;
  /** Last PASTE_END.length - 1 characters of the buffer, in case the marker is split. */
  tail: string;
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
  private paste: PasteBuffer | null = null;
  private endedWithCRAt = Number.NEGATIVE_INFINITY;
  private lastPasteAt = Number.NEGATIVE_INFINITY;
  /** Set once the terminal has sent a bracketed paste: the line-count heuristic is then off. */
  private sawBracketedPaste = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private utf8: StringDecoder | undefined;
  private readonly onTimeout: InputDecoderOptions["onTimeout"];
  private readonly escapeTimeoutMs: number;
  private readonly pasteTimeoutMs: number;
  private readonly now: () => number;
  private readonly ctrlBackspace: boolean;
  private readonly lineMode: boolean;
  private readonly focusEvents: boolean;

  constructor(options: InputDecoderOptions = {}) {
    this.onTimeout = options.onTimeout;
    this.escapeTimeoutMs = options.escapeTimeoutMs ?? ESCAPE_TIMEOUT_MS;
    this.pasteTimeoutMs = options.pasteTimeoutMs ?? PASTE_TIMEOUT_MS;
    this.now = options.now ?? Date.now;
    this.ctrlBackspace = options.ctrlBackspace ?? false;
    this.lineMode = options.lineMode ?? false;
    this.focusEvents = options.focusEvents ?? false;
  }

  feed(chunk: string | Buffer): InputEvent[] {
    // Buffers may end inside a multi-byte character: keep the tail for the next chunk.
    let data: string;
    if (typeof chunk === "string") {
      data = chunk;
    } else {
      this.utf8 ??= new StringDecoder("utf8");
      data = this.utf8.write(chunk);
    }
    this.clearTimer();
    if (this.lineMode) data = data.replace(/\r\n?|\n/g, "\r");
    const now = this.now();
    // A CRLF split across chunks is still one Enter, not Enter + Ctrl+J. A LF
    // that comes later is a deliberate Ctrl+J.
    if (
      this.paste === null &&
      data.startsWith("\n") &&
      now - this.endedWithCRAt <= CRLF_WINDOW_MS
    ) {
      data = data.slice(1);
      this.endedWithCRAt = Number.NEGATIVE_INFINITY;
    }
    if (data.endsWith("\r")) this.endedWithCRAt = now;

    if (this.paste === null && this.pending === "" && !data.includes("\x1b")) {
      // Fallback paste detection when bracketed paste is unavailable: several
      // printable characters plus an Enter that is not the last character can
      // only come from a paste, and must not submit half of it. Later chunks of
      // the same paste arrive within a few ms and join it instead of typing.
      // The heuristic is off once the terminal has proven it brackets pastes.
      const continuing = now - this.lastPasteAt <= PASTE_COALESCE_MS && hasPrintable(data);
      if (!this.sawBracketedPaste && (continuing || isUnbracketedPaste(data))) {
        this.lastPasteAt = now;
        return [{ type: "paste", text: data }];
      }
    }

    const events = this.decode(this.takePending() + data, false);
    this.armTimer();
    return events;
  }

  private armTimer(): void {
    if (!this.onTimeout) return;
    if (this.pending !== "") {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        const released = this.decode(this.takePending(), true);
        if (released.length > 0) this.onTimeout?.(released);
      }, this.escapeTimeoutMs);
    } else if (this.paste !== null) {
      // The end marker never came (lost, or the program that was pasting died).
      this.timer = setTimeout(() => {
        this.timer = undefined;
        const released = this.flush();
        if (released.length > 0) this.onTimeout?.(released);
      }, this.pasteTimeoutMs);
    } else {
      return;
    }
    this.timer.unref?.();
  }

  /** Releases everything buffered: pending escapes as keys, an unfinished paste as a paste. */
  flush(): InputEvent[] {
    this.clearTimer();
    const events = this.decode(this.takePending(), true);
    if (this.paste !== null) {
      events.push({ type: "paste", text: this.paste.parts.join("") });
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
      // Inside a bracketed paste: buffer until the end marker. Only the new
      // chunk plus the last bytes of the buffer can hold the marker.
      if (this.paste !== null) {
        const paste = this.paste;
        const chunk = str.slice(i);
        const window = paste.tail + chunk;
        const at = window.indexOf(PASTE_END);
        if (at === -1) {
          paste.parts.push(chunk);
          paste.length += chunk.length;
          paste.tail = window.slice(-(PASTE_END.length - 1));
          if (paste.length > PASTE_MAX_CHARS) {
            // Flush in pieces rather than holding unbounded memory. The tail
            // stays buffered: it may be the first half of a split end marker.
            const all = paste.parts.join("");
            const keep = paste.tail;
            events.push({ type: "paste", text: all.slice(0, all.length - keep.length) });
            this.paste = { parts: [keep], length: keep.length, tail: keep };
          }
          return events;
        }
        const joined = paste.parts.join("") + chunk;
        const cut = paste.length - paste.tail.length + at;
        events.push({ type: "paste", text: joined.slice(0, cut) });
        this.paste = null;
        // Continue with what followed the end marker.
        str = joined.slice(cut + PASTE_END.length);
        i = 0;
        continue;
      }

      if (str.startsWith(PASTE_START, i)) {
        this.sawBracketedPaste = true;
        this.paste = { parts: [], length: 0, tail: "" };
        i += PASTE_START.length;
        continue;
      }

      const code = str.charCodeAt(i);

      if (code === 0x1b) {
        const parsed = parseEscape(str, i, final, this.ctrlBackspace, this.focusEvents);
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
        events.push(key("backspace", code === 8 && this.ctrlBackspace ? { ctrl: true } : {}));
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

      if (code === 0) {
        // NUL: Ctrl+Space in terminals without the kitty protocol.
        events.push(key("char", { ctrl: true, text: " " }));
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

function hasPrintable(data: string): boolean {
  for (const ch of data) if ((ch.codePointAt(0) ?? 0) >= 32) return true;
  return false;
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
 * Length of a string-type sequence (OSC ESC ], DCS ESC P, SOS ESC X, PM ESC ^,
 * APC ESC _) starting at str[i], ended by BEL (OSC only) or ST (ESC \ or the
 * C1 byte 0x9c). Returns -1 when the terminator has not arrived yet.
 */
function stringSequenceLength(str: string, i: number): number {
  const isOsc = str[i + 1] === "]";
  for (let j = i + 2; j < str.length; j++) {
    const c = str.charCodeAt(j);
    if ((isOsc && c === 7) || c === 0x9c) return j + 1 - i;
    if (c === 0x1b && str[j + 1] === "\\") return j + 2 - i;
    if (c === 0x1b && j + 1 >= str.length) return -1;
    if (j - i > MAX_STRING_SEQUENCE) return j - i;
  }
  return -1;
}

/**
 * Parses the escape sequence starting at str[i] (an ESC). Returns
 * "incomplete" when the chunk ends mid-sequence, unless `final` is set, in
 * which case a lone ESC is the Esc key and ESC + char is Alt+char.
 */
function parseEscape(
  str: string,
  i: number,
  final: boolean,
  ctrlBackspace = false,
  focusEvents = false,
): Parsed {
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
      if (!final) return "incomplete";
      // Timed out mid-sequence: ESC [ alone is Alt+[, but a cut sequence with
      // parameters must not leak its digits into the composer as text.
      return j > i + 2 ? { event: null, length: j - i } : altChar(next);
    }
    if (finalCode < 0x40 || finalCode > 0x7e) {
      // Malformed: drop the ESC [ prefix and carry on.
      return { event: null, length: 2 };
    }
    const params = str.slice(i + 2, j);
    if (finalCode === 0x4d && params === "") {
      // Legacy X10 mouse report: ESC [ M followed by button, x and y bytes.
      if (j + 3 >= str.length) {
        return final ? { event: null, length: str.length - i } : "incomplete";
      }
      return { event: x10Mouse(str, j + 1), length: j + 4 - i };
    }
    return { event: csiEvent(params, str[j] ?? "", focusEvents), length: j + 1 - i };
  }

  if (next === "]" || next === "P" || next === "X" || next === "^" || next === "_") {
    // OSC / DCS / SOS / PM / APC: terminal replies (colors, device attributes)
    // that are not typing. Consume them whole. A bare Alt+P or Alt+] only
    // reaches this branch with a terminator or a long run behind it.
    const len = stringSequenceLength(str, i);
    if (len === -1) {
      return final ? { event: key("char", { alt: true, text: next }), length: 2 } : "incomplete";
    }
    return { event: null, length: len };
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
    // A run of three or more ESCs: Alt+Esc for the first two, the rest is
    // parsed on its own (no recursion as deep as the run).
    if (str.charCodeAt(i + 2) === 0x1b) return { event: key("escape", { alt: true }), length: 2 };
    const inner = parseEscape(str, i + 1, final, ctrlBackspace, focusEvents);
    if (inner === "incomplete") return "incomplete";
    const event = inner.event?.type === "key" ? { ...inner.event, alt: true } : inner.event;
    return { event, length: inner.length + 1 };
  }

  // Alt+Enter: ESC CR or ESC LF.
  if (next === "\r" || next === "\n") {
    return { event: key("enter", { alt: true, text: "\n" }), length: 2 };
  }

  // Alt+Backspace (ESC DEL, or ESC BS on terminals that send 0x08).
  if (next === "\x7f" || next === "\b") {
    return {
      event: key("backspace", { alt: true, ctrl: next === "\b" && ctrlBackspace }),
      length: 2,
    };
  }
  if (next === "\t") return { event: key("tab", { alt: true }), length: 2 };

  // Alt+Ctrl+letter: ESC followed by a C0 control byte.
  const nextCode = next.charCodeAt(0);
  if (nextCode >= 1 && nextCode <= 26) {
    return {
      event: key("char", { alt: true, ctrl: true, text: String.fromCharCode(96 + nextCode) }),
      length: 2,
    };
  }
  if (nextCode < 32) return { event: null, length: 2 };

  // Alt + character: ESC <char> (one code point).
  const cp = str.codePointAt(i + 1) ?? 0;
  const ch = String.fromCodePoint(cp);
  return { event: key("char", { alt: true, text: ch }), length: 1 + ch.length };
}

function altChar(ch: string): { event: InputEvent; length: number } {
  return { event: key("char", { alt: true, text: ch }), length: 2 };
}

/** Decodes the three bytes after ESC [ M (button + 32, x + 32, y + 32). */
function x10Mouse(str: string, at: number): InputEvent | null {
  const byte = (k: number) => {
    const c = str.charCodeAt(at + k);
    return c > 0xff ? 0 : c;
  };
  const cb = byte(0) - 32;
  const x = byte(1) - 32;
  const y = byte(2) - 32;
  if (cb < 0) return null;
  if ((cb & 64) !== 0) return { type: "mouse", x, y, button: cb, action: "wheel" };
  return { type: "mouse", x, y, button: cb, action: (cb & 3) === 3 ? "up" : "down" };
}

/**
 * The kitty event type of a "modifiers:event" parameter (CSI 1;5:3 A is a Ctrl+Up release).
 * Nothing for a plain modifier parameter, so legacy sequences keep their shape.
 */
function eventOf(param: string | undefined): Partial<KeyEvent> {
  const event = (param ?? "").split(":")[1];
  if (event === undefined) return {};
  return { kind: event === "3" ? "release" : event === "2" ? "repeat" : "press", kitty: true };
}

/** Maps a complete CSI sequence (parameters + final byte) to a key event. */
function csiEvent(params: string, finalByte: string, focusEvents = false): InputEvent | null {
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

  // Focus reporting (?1004): CSI I (in) and CSI O (out).
  if (focusEvents && params === "" && (finalByte === "I" || finalByte === "O")) {
    return { type: "focus", focused: finalByte === "I" };
  }

  // Windows Terminal / ConPTY win32-input-mode: CSI Vk ; Sc ; Uc ; Kd ; Cs ; Rc _
  if (finalByte === "_") return win32Event(parts);

  if (finalByte === "u") {
    // Kitty keyboard protocol: CSI codepoint[:alternates] ; modifiers[:event] u
    const cp = Number.parseInt((parts[0] ?? "").split(":")[0] ?? "", 10);
    if (!Number.isFinite(cp)) return null;
    // CSI cp[:shifted[:base]] ; mods[:event] [; text[:text...]] u
    const cpParts = (parts[0] ?? "").split(":");
    const modParts = (parts[1] ?? "").split(":");
    const event = modParts[1];
    return codepointEvent(cp, modifiers(modParts[0] || "1"), {
      kind: event === "3" ? "release" : event === "2" ? "repeat" : "press",
      shifted: Number.parseInt(cpParts[1] ?? "", 10),
      text: textParam(parts[2]),
      kitty: true,
    });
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
    const mods = { ...modifiers(parts[1]), ...eventOf(parts[1]) };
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

  const last = parts.length > 1 ? parts[parts.length - 1] : "1";
  const mods = { ...modifiers(last), ...eventOf(last) };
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

/** Virtual-key codes (win32-input-mode) that are keys without a character. */
const WIN32_VK_KEYS: Record<number, KeyName> = {
  8: "backspace",
  9: "tab",
  13: "enter",
  27: "escape",
  33: "pageup",
  34: "pagedown",
  35: "end",
  36: "home",
  37: "left",
  38: "up",
  39: "right",
  40: "down",
  45: "insert",
  46: "delete",
};

/**
 * Decodes one win32-input-mode record: Vk (virtual key), Sc (scan code), Uc
 * (Unicode char, 0 for none), Kd (1 down, 0 up), Cs (control key state), Rc
 * (repeat count). Key releases, bare modifiers and lone surrogate halves mean
 * nothing here and are dropped; a repeat count above 1 is a single event.
 */
function win32Event(parts: string[]): InputEvent | null {
  const num = (i: number, dflt: number): number => {
    const n = Number.parseInt(parts[i] ?? "", 10);
    return Number.isFinite(n) ? n : dflt;
  };
  const vk = num(0, 0);
  const uc = num(2, 0);
  const down = num(3, 1) !== 0;
  const cs = num(4, 0);
  if (!down) return null;
  const rightAlt = (cs & 0x01) !== 0;
  const leftAlt = (cs & 0x02) !== 0;
  const rightCtrl = (cs & 0x04) !== 0;
  const leftCtrl = (cs & 0x08) !== 0;
  const shift = (cs & 0x10) !== 0;
  const ctrl = leftCtrl || rightCtrl;
  const alt = leftAlt || rightAlt;
  const named = WIN32_VK_KEYS[vk];

  if (uc === 0) {
    // No character: a navigation key, or a bare modifier (Shift, Ctrl, Alt, Caps Lock, ...).
    if (!named || named === "enter" || named === "escape") return null;
    return key(named, { shift, ctrl, alt });
  }
  if (uc === 13) return key("enter", { shift, ctrl, alt, text: "\n" });
  if (uc === 27) return key("escape", { alt });
  if (uc === 8 || uc === 127) return key("backspace", { ctrl, alt });
  if (uc === 9) return key("tab", { shift, alt });
  if (uc >= 1 && uc <= 26) {
    return key("char", { ctrl: true, alt, text: String.fromCharCode(96 + uc) });
  }
  if (uc < 32 || (uc >= 0xd800 && uc <= 0xdfff) || uc > 0x10ffff) return null;
  // AltGr reports as Ctrl+Alt and still types its character.
  const altGr = rightAlt || (ctrl && alt);
  return key("char", { alt: alt && !altGr, text: String.fromCodePoint(uc) });
}

/** The associated-text field of a kitty key event (flag 16): codepoints joined by ":". */
function textParam(param: string | undefined): string | undefined {
  if (!param) return undefined;
  let out = "";
  for (const part of param.split(":")) {
    const cp = Number.parseInt(part, 10);
    if (!Number.isFinite(cp) || cp < 32 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff))
      continue;
    out += String.fromCodePoint(cp);
  }
  return out === "" ? undefined : out;
}

/** What a kitty `CSI u` event adds to its codepoint and modifiers. */
interface CodepointExtras {
  kind?: KeyEvent["kind"];
  /** Alternate "shifted key" codepoint (flag 4), NaN when absent. */
  shifted?: number;
  /** Associated text (flag 16). */
  text?: string | undefined;
  kitty?: boolean;
}

/** Key event for a kitty / modifyOtherKeys codepoint with modifiers. */
function codepointEvent(
  cp: number,
  mods: Pick<KeyEvent, "shift" | "alt" | "ctrl" | "meta">,
  extras: CodepointExtras = {},
): InputEvent | null {
  const meta: Partial<KeyEvent> = {
    kind: extras.kind ?? "press",
    ...(extras.kitty ? { kitty: true } : {}),
  };
  const name = kittyCodepointToKey(cp);
  if (name === "enter") return key("enter", { ...mods, ...meta, text: "\n" });
  if (name !== "char") return key(name, { ...mods, ...meta });
  // Unmapped functional keys live in the Unicode private use area: never insert them.
  if (cp >= 0xe000 && cp <= 0xf8ff) return null;
  // Garbage (beyond Unicode, or a lone surrogate) is not a key; fromCodePoint would throw.
  if (!isScalar(cp)) return null;
  // With "report all keys" (flag 8) every typed character arrives this way. The associated
  // text, when the terminal sends it, is exactly what the key types (layout, shift, dead keys).
  // Without it, a shifted key is its alternate codepoint or the upper-cased letter.
  const typing = !mods.ctrl && !mods.alt && !mods.meta;
  let text = String.fromCodePoint(cp);
  if (typing && extras.text !== undefined) text = extras.text;
  else if (typing && mods.shift) {
    const sh = extras.shifted;
    text =
      sh !== undefined && sh >= 32 && isScalar(sh) ? String.fromCodePoint(sh) : text.toUpperCase();
  }
  // Ctrl+letter is reported lower-case, like the legacy control bytes.
  return key("char", { ...mods, ...meta, text: mods.ctrl ? text.toLowerCase() : text });
}

/** A Unicode scalar value: an integer in range that is not a surrogate. */
function isScalar(cp: number): boolean {
  return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff);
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
