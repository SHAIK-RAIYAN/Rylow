import type { InputEvent, KeyName } from "./interface.js";

/**
 * Decodes raw terminal input bytes/strings into normalized InputEvents.
 * Handles Kitty keyboard protocol, bracketed paste, ANSI escape sequences,
 * control codes, and standard printable UTF-8 characters.
 */
export function decodeInput(data: string | Buffer): InputEvent[] {
  const str = typeof data === "string" ? data : data.toString("utf8");
  const events: InputEvent[] = [];

  let i = 0;
  while (i < str.length) {
    // 1. Bracketed paste: \x1b[200~ ... \x1b[201~
    if (str.startsWith("\x1b[200~", i)) {
      const endIdx = str.indexOf("\x1b[201~", i + 6);
      if (endIdx !== -1) {
        const text = str.slice(i + 6, endIdx);
        events.push({ type: "paste", text });
        i = endIdx + 6;
        continue;
      }
    }

    // 2. Escape sequence: starts with \x1b
    if (str.charCodeAt(i) === 0x1b) {
      // Standalone escape at end of chunk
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

      // CSI sequences: \x1b[
      if (nextChar === "[") {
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
          const code = seqMatch[1];
          let key: KeyName = "char";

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
              key = "tab"; // Shift-tab
              break;
            case "~":
              if (code === "1" || code === "7") key = "home";
              else if (code === "4" || code === "8") key = "end";
              else if (code === "3")
                key = "backspace"; // Delete key treated as backspace in composer
              else if (code === "5") key = "pageup";
              else if (code === "6") key = "pagedown";
              break;
          }

          events.push({
            type: "key",
            key,
            ctrl: false,
            alt: false,
            shift: finalChar === "Z",
            meta: false,
            kind: "press",
          });
          i += seqMatch[0].length;
          continue;
        }

        // Unrecognized CSI, consume \x1b[
        i += 2;
        continue;
      }

      // SS3 sequences: \x1bO[A-D] (some terminals for arrow keys)
      if (nextChar === "O") {
        const ss3Char = str[i + 2];
        let key: KeyName | null = null;
        if (ss3Char === "A") key = "up";
        else if (ss3Char === "B") key = "down";
        else if (ss3Char === "C") key = "right";
        else if (ss3Char === "D") key = "left";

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
      events.push({
        type: "key",
        key: "char",
        ctrl: false,
        alt: true,
        shift: false,
        meta: false,
        text: nextChar,
        kind: "press",
      });
      i += 2;
      continue;
    }

    const char = str[i] ?? "";
    const code = str.charCodeAt(i);

    // 3. Control characters
    if (code === 13 || code === 10) {
      // Enter (CR or LF)
      // Consume CRLF as single enter if pair
      if (code === 13 && str.charCodeAt(i + 1) === 10) {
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
    } else if (code === 127 || code === 8) {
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
    } else if (code === 9) {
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
    } else if (code === 3) {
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
    } else if (code === 4) {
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
    } else if (code >= 1 && code <= 26) {
      // Other Ctrl+A through Ctrl+Z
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
    } else {
      // Printable UTF-8 character
      events.push({
        type: "key",
        key: "char",
        ctrl: false,
        alt: false,
        shift: false,
        meta: false,
        text: char,
        kind: "press",
      });
    }

    i++;
  }

  return events;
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
