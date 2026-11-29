import type { InputEvent, KeyName } from "./interface.js";

export interface InputDecoderOptions {
  onEvents?: ((events: InputEvent[]) => void) | undefined;
}

/**
 * Stateful terminal input decoder.
 * Buffers chunks across bracketed paste and partial escape sequences,
 * and iterates printable characters by Unicode code point / grapheme cluster.
 */
export class InputDecoder {
  private inPaste = false;
  private pasteBuffer = "";
  private pending = "";
  private pendingTimer: NodeJS.Timeout | null = null;
  private lastCharWasCR = false;
  private onEvents?: ((events: InputEvent[]) => void) | undefined;
  private static segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

  constructor(options?: InputDecoderOptions) {
    this.onEvents = options?.onEvents;
  }

  public dispose(): void {
    if (this.pendingTimer) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
    this.pending = "";
    this.pasteBuffer = "";
    this.inPaste = false;
    this.lastCharWasCR = false;
  }

  public flush(): InputEvent[] {
    if (this.pendingTimer) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
    const events: InputEvent[] = [];
    if (this.pending) {
      const p = this.pending;
      this.pending = "";
      if (p === "\x1b") {
        events.push({
          type: "key",
          key: "escape",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        });
      } else {
        events.push(...this.decodeChunk(p, true));
      }
    }
    return events;
  }

  public feed(chunk: string | Buffer): InputEvent[] {
    const rawStr = typeof chunk === "string" ? chunk : chunk.toString("utf8");
    if (!rawStr) return [];

    if (this.pendingTimer) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }

    const str = this.pending + rawStr;
    this.pending = "";

    return this.decodeChunk(str, false);
  }

  private schedulePendingTimer(): void {
    if (this.pendingTimer) {
      clearTimeout(this.pendingTimer);
    }
    this.pendingTimer = setTimeout(() => {
      this.pendingTimer = null;
      const events = this.flush();
      if (events.length > 0 && this.onEvents) {
        this.onEvents(events);
      }
    }, 30);
  }

  private decodeChunk(str: string, isFlush: boolean): InputEvent[] {
    const events: InputEvent[] = [];

    // 1. If currently inside bracketed paste:
    if (this.inPaste) {
      this.pasteBuffer += str;
      const endIdx = this.pasteBuffer.indexOf("\x1b[201~");
      if (endIdx !== -1) {
        const text = this.pasteBuffer.slice(0, endIdx);
        const remainder = this.pasteBuffer.slice(endIdx + 6);
        this.pasteBuffer = "";
        this.inPaste = false;
        events.push({ type: "paste", text });
        if (remainder) {
          events.push(...this.decodeChunk(remainder, isFlush));
        }
      }
      return events;
    }

    // 2. Check for bracketed paste start
    const pasteStartIdx = str.indexOf("\x1b[200~");
    if (pasteStartIdx !== -1) {
      if (pasteStartIdx > 0) {
        events.push(...this.decodeChunk(str.slice(0, pasteStartIdx), isFlush));
      }
      this.inPaste = true;
      this.pasteBuffer = "";
      const remainder = str.slice(pasteStartIdx + 6);
      events.push(...this.decodeChunk(remainder, isFlush));
      return events;
    }

    // 3. Fallback paste detection (when not in bracketed paste)
    if (!isFlush && !str.includes("\x1b")) {
      let printableCount = 0;
      for (const ch of str) {
        const code = ch.codePointAt(0);
        if (code !== undefined && code >= 32 && code !== 127) {
          printableCount++;
        }
      }
      const rIdx = str.indexOf("\r");
      const nIdx = str.indexOf("\n");
      const hasInteriorNewline =
        (rIdx !== -1 && rIdx < str.length - 1) || (nIdx !== -1 && nIdx < str.length - 1);
      if (printableCount > 1 && hasInteriorNewline) {
        return [{ type: "paste", text: str }];
      }
    }

    // 4. Token-by-token parsing
    let i = 0;
    while (i < str.length) {
      // Escape sequence: starts with \x1b
      if (str.charCodeAt(i) === 0x1b) {
        // Incomplete sequence check (unless flushing)
        if (!isFlush) {
          // Lone \x1b at the very end
          if (i === str.length - 1) {
            this.pending = str.slice(i);
            this.schedulePendingTimer();
            break;
          }
          // \x1b[ at the end or incomplete CSI sequence (no byte in 0x40..0x7E)
          if (str[i + 1] === "[") {
            let hasFinalByte = false;
            for (let j = i + 2; j < str.length; j++) {
              const code = str.charCodeAt(j);
              if (code >= 0x40 && code <= 0x7e) {
                hasFinalByte = true;
                break;
              }
            }
            if (!hasFinalByte) {
              this.pending = str.slice(i);
              this.schedulePendingTimer();
              break;
            }
          } else if (str[i + 1] === "O" && i + 2 >= str.length) {
            // \x1bO waiting for final char
            this.pending = str.slice(i);
            this.schedulePendingTimer();
            break;
          } else if (str[i + 1] === "\x1b" && i + 2 >= str.length) {
            // \x1b\x1b waiting
            this.pending = str.slice(i);
            this.schedulePendingTimer();
            break;
          }
        }

        // Standalone escape at end of chunk (during flush or if not handled by pending)
        if (i + 1 >= str.length) {
          events.push({
            type: "key",
            key: "escape",
            ctrl: false,
            alt: false,
            shift: false,
            meta: false,
            kind: "press",
          });
          i++;
          continue;
        }

        const nextChar = str[i + 1];

        // Alt + Enter: \x1b\r or \x1b\n
        if (nextChar === "\r" || nextChar === "\n") {
          let skip = 2;
          if (nextChar === "\r" && str[i + 2] === "\n") {
            skip = 3;
          }
          events.push({
            type: "key",
            key: "enter",
            ctrl: false,
            alt: true,
            shift: false,
            meta: false,
            text: "\n",
            kind: "press",
          });
          i += skip;
          continue;
        }

        // Alt + Arrow: \x1b\x1b[A, \x1b\x1b[B, etc.
        if (str.startsWith("\x1b\x1b[A", i)) {
          events.push({
            type: "key",
            key: "up",
            ctrl: false,
            alt: true,
            shift: false,
            meta: false,
            kind: "press",
          });
          i += 4;
          continue;
        }
        if (str.startsWith("\x1b\x1b[B", i)) {
          events.push({
            type: "key",
            key: "down",
            ctrl: false,
            alt: true,
            shift: false,
            meta: false,
            kind: "press",
          });
          i += 4;
          continue;
        }
        if (str.startsWith("\x1b\x1b[C", i)) {
          events.push({
            type: "key",
            key: "right",
            ctrl: false,
            alt: true,
            shift: false,
            meta: false,
            kind: "press",
          });
          i += 4;
          continue;
        }
        if (str.startsWith("\x1b\x1b[D", i)) {
          events.push({
            type: "key",
            key: "left",
            ctrl: false,
            alt: true,
            shift: false,
            meta: false,
            kind: "press",
          });
          i += 4;
          continue;
        }

        // CSI sequences: \x1b[
        if (nextChar === "[") {
          // Focus events: \x1b[I or \x1b[O
          if (str.startsWith("\x1b[I", i) || str.startsWith("\x1b[O", i)) {
            i += 3;
            continue;
          }

          // Kitty keyboard protocol: \x1b[<codepoint>;<modifiers>u or \x1b[<codepoint>u
          // biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escape character in terminal parser
          const kittyMatch = str.slice(i).match(/^\x1b\[(\d+)(?:;(\d+))?(?::(\d+))?u/);
          if (kittyMatch) {
            const codepoint = Number.parseInt(kittyMatch[1] ?? "0", 10);
            const rawMod = Number.parseInt(kittyMatch[2] ?? "1", 10) - 1;
            const shift = (rawMod & 1) !== 0;
            const alt = (rawMod & 2) !== 0;
            const ctrl = (rawMod & 4) !== 0;
            const meta = (rawMod & 8) !== 0;

            const key = kittyCodepointToKey(codepoint);
            const text =
              key === "char" ? String.fromCodePoint(codepoint) : key === "enter" ? "\n" : undefined;

            events.push({
              type: "key",
              key,
              ctrl,
              alt,
              shift,
              meta,
              text,
              kind: "press",
            });
            i += kittyMatch[0].length;
            continue;
          }

          // Standard ANSI cursor & navigation keys
          // biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escape character in terminal parser
          const seqMatch = str.slice(i).match(/^\x1b\[([0-9;]*)([A-Za-z~])/);
          if (seqMatch) {
            const finalChar = seqMatch[2];
            const code = seqMatch[1] ?? "";
            let key: KeyName = "char";
            let shift = finalChar === "Z";
            let ctrl = false;
            let alt = false;

            // Parse modifiers
            if (code.startsWith("27;")) {
              const parts = code.split(";");
              const mod = Number.parseInt(parts[1] ?? "1", 10) - 1;
              const cp = Number.parseInt(parts[2] ?? "0", 10);
              if (cp === 13) {
                key = "enter";
                shift = (mod & 1) !== 0;
                alt = (mod & 2) !== 0;
                ctrl = (mod & 4) !== 0;
              }
            } else if (code.startsWith("13;")) {
              const parts = code.split(";");
              const mod = Number.parseInt(parts[1] ?? "1", 10) - 1;
              key = "enter";
              shift = (mod & 1) !== 0;
              alt = (mod & 2) !== 0;
              ctrl = (mod & 4) !== 0;
            } else if (code.includes(";")) {
              const parts = code.split(";");
              const mod = Number.parseInt(parts[parts.length - 1] ?? "1", 10) - 1;
              shift = (mod & 1) !== 0 || shift;
              alt = (mod & 2) !== 0;
              ctrl = (mod & 4) !== 0;
            }

            if (key === "enter") {
              // already determined above
            } else if (code === "27;2;13" || code === "13;2") {
              key = "enter";
              shift = true;
            } else {
              switch (finalChar) {
                case "A":
                  key = "up";
                  break;
                case "B":
                  key = "down";
                  break;
                case "C":
                  key = "right";
                  break;
                case "D":
                  key = "left";
                  break;
                case "H":
                  key = "home";
                  break;
                case "F":
                  key = "end";
                  break;
                case "Z":
                  key = "tab";
                  shift = true; // Shift-tab
                  break;
                case "~":
                  if (code === "1" || code.startsWith("1;")) key = "home";
                  else if (code === "4" || code.startsWith("4;")) key = "end";
                  else if (code === "7" || code.startsWith("7;")) key = "home";
                  else if (code === "8" || code.startsWith("8;")) key = "end";
                  else if (code === "3" || code.startsWith("3;")) key = "delete";
                  else if (code === "2" || code.startsWith("2;")) key = "insert";
                  else if (code === "5" || code.startsWith("5;")) key = "pageup";
                  else if (code === "6" || code.startsWith("6;")) key = "pagedown";
                  break;
              }
            }

            events.push({
              type: "key",
              key,
              ctrl,
              alt,
              shift,
              meta: false,
              text: key === "enter" ? "\n" : undefined,
              kind: "press",
            });
            i += seqMatch[0].length;
            continue;
          }

          // Unrecognized CSI, consume \x1b[
          i += 2;
          continue;
        }

        // SS3 sequences: \x1bO[A-D,H,F]
        if (nextChar === "O") {
          const ss3Char = str[i + 2];
          let key: KeyName | null = null;
          if (ss3Char === "A") key = "up";
          else if (ss3Char === "B") key = "down";
          else if (ss3Char === "C") key = "right";
          else if (ss3Char === "D") key = "left";
          else if (ss3Char === "H") key = "home";
          else if (ss3Char === "F") key = "end";

          if (key) {
            events.push({
              type: "key",
              key,
              ctrl: false,
              alt: false,
              shift: false,
              meta: false,
              kind: "press",
            });
            i += 3;
            continue;
          }
        }

        // Alt + character: \x1b<char>
        const nextCp = str.codePointAt(i + 1) ?? 0;
        const nextGrapheme = String.fromCodePoint(nextCp);
        events.push({
          type: "key",
          key: "char",
          ctrl: false,
          alt: true,
          shift: false,
          meta: false,
          text: nextGrapheme,
          kind: "press",
        });
        i += 1 + nextGrapheme.length;
        continue;
      }

      const code = str.charCodeAt(i);

      // 0x00 (Ctrl+Space) -> ignore
      if (code === 0) {
        i++;
        continue;
      }

      // Enter (CR or LF)
      if (code === 13) {
        this.lastCharWasCR = true;
        if (str.charCodeAt(i + 1) === 10) {
          i++;
        }
        events.push({
          type: "key",
          key: "enter",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          text: "\n",
          kind: "press",
        });
        i++;
        continue;
      }

      if (code === 10) {
        if (this.lastCharWasCR) {
          this.lastCharWasCR = false;
          i++;
          continue;
        }
        this.lastCharWasCR = false;
        // Lone \n: Ctrl+J / Shift+Enter
        events.push({
          type: "key",
          key: "enter",
          ctrl: false,
          alt: false,
          shift: true,
          meta: false,
          text: "\n",
          kind: "press",
        });
        i++;
        continue;
      }

      this.lastCharWasCR = false;

      if (code === 127 || code === 8) {
        // Backspace
        events.push({
          type: "key",
          key: "backspace",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        });
        i++;
        continue;
      }

      if (code === 9) {
        // Tab
        events.push({
          type: "key",
          key: "tab",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        });
        i++;
        continue;
      }

      if (code === 3) {
        // Ctrl+C
        events.push({
          type: "key",
          key: "char",
          ctrl: true,
          alt: false,
          shift: false,
          meta: false,
          text: "c",
          kind: "press",
        });
        i++;
        continue;
      }

      if (code === 4) {
        // Ctrl+D
        events.push({
          type: "key",
          key: "char",
          ctrl: true,
          alt: false,
          shift: false,
          meta: false,
          text: "d",
          kind: "press",
        });
        i++;
        continue;
      }

      if (code >= 1 && code <= 26) {
        const letter = String.fromCharCode(96 + code);
        events.push({
          type: "key",
          key: "char",
          ctrl: true,
          alt: false,
          shift: false,
          meta: false,
          text: letter,
          kind: "press",
        });
        i++;
        continue;
      }

      // Printable character by grapheme cluster / code point
      const remainingStr = str.slice(i);
      const [firstSegment] = InputDecoder.segmenter.segment(remainingStr);
      const nextCp = str.codePointAt(i) ?? 0;
      const ch = firstSegment ? firstSegment.segment : String.fromCodePoint(nextCp);

      events.push({
        type: "key",
        key: "char",
        ctrl: false,
        alt: false,
        shift: false,
        meta: false,
        text: ch,
        kind: "press",
      });
      i += ch.length;
    }

    return events;
  }
}

/**
 * Decodes raw terminal input bytes/strings into normalized InputEvents.
 * Handles Kitty keyboard protocol, bracketed paste, ANSI escape sequences,
 * control codes, and standard printable UTF-8 characters.
 */
export function decodeInput(data: string | Buffer): InputEvent[] {
  const decoder = new InputDecoder();
  return decoder.feed(data).concat(decoder.flush());
}

function kittyCodepointToKey(cp: number): KeyName {
  switch (cp) {
    case 13:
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
