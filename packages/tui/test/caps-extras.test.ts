import { describe, expect, it } from "vitest";
import { detectCaps } from "../src/caps/detect.js";
import { PiTuiRenderer } from "../src/renderer/adapter-pitui.js";
import { decodeInput } from "../src/renderer/input.js";
import { ttyCaps } from "./helpers/virtual-term.js";

describe("capability and decoder extras (P05-T15)", () => {
  it("NO_COLOR does not disable bracketed paste on a TTY", () => {
    const caps = detectCaps({ NO_COLOR: "1", TERM: "xterm" }, { isTTY: true, platform: "linux" });
    expect(caps.colorDepth).toBe(0);
    expect(caps.bracketedPaste).toBe(true);
    expect(detectCaps({ TERM: "xterm" }, { isTTY: false, platform: "linux" }).bracketedPaste).toBe(
      false,
    );
  });

  it("wraps frames in synchronized output only where the terminal supports it", async () => {
    for (const synchronizedOutput of [true, false]) {
      let out = "";
      const stdout = {
        write: (s: string) => {
          out += s;
          return true;
        },
      } as unknown as NodeJS.WritableStream;
      const r = new PiTuiRenderer(ttyCaps({ synchronizedOutput }), { stdout });
      await r.start();
      out = "";
      r.render({ committed: [], live: [[{ text: "x" }]] });
      expect(out.startsWith("\x1b[?2026h")).toBe(synchronizedOutput);
      expect(out.endsWith("\x1b[?2026l")).toBe(synchronizedOutput);
      expect(out).toContain("x");
      await r.stop();
    }
  });

  it("decodes SS3 Home/End, Alt+arrows, and ignores focus events and Ctrl+Space", () => {
    expect(decodeInput("\x1bOH")[0]).toMatchObject({ key: "home" });
    expect(decodeInput("\x1bOF")[0]).toMatchObject({ key: "end" });
    const altUp = decodeInput("\x1b\x1b[A");
    expect(altUp).toHaveLength(1);
    expect(altUp[0]).toMatchObject({ key: "up", alt: true });
    expect(decodeInput("\x1b[I")).toEqual([]);
    expect(decodeInput("\x1b[O")).toEqual([]);
    // NUL is Ctrl+Space (voice on/off), not nothing.
    expect(decodeInput("\x00")).toMatchObject([{ key: "char", text: " ", ctrl: true }]);
    expect(decodeInput("a\x1b[Ib")).toHaveLength(2);
  });
});
