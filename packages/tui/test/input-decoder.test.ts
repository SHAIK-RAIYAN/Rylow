import { describe, expect, it } from "vitest";
import { decodeInput, InputDecoder } from "../src/renderer/input.js";
import type { InputEvent } from "../src/renderer/interface.js";

const keys = (events: InputEvent[]) =>
  events.map((e) => (e.type === "key" ? `${e.key}${e.text ? `:${e.text}` : ""}` : e.type));

describe("InputDecoder (P05-T06)", () => {
  it("a paste split across chunks is one paste event, and its Enter does not submit", () => {
    const d = new InputDecoder();
    expect(d.feed("\x1b[200~ab")).toEqual([]);
    expect(d.feed("c\rd\x1b[201~")).toEqual([{ type: "paste", text: "abc\rd" }]);
  });

  it("the paste end marker may itself be split", () => {
    const d = new InputDecoder();
    expect(d.feed("\x1b[200~line1\nline2\x1b[20")).toEqual([]);
    const events = d.feed("1~x");
    expect(events[0]).toEqual({ type: "paste", text: "line1\nline2" });
    expect(keys(events.slice(1))).toEqual(["char:x"]);
  });

  it("an escape sequence split across chunks is one key", () => {
    const d = new InputDecoder();
    expect(d.feed("\x1b[")).toEqual([]);
    const events = d.feed("A");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "key", key: "up" });

    const d2 = new InputDecoder();
    expect(d2.feed("\x1b")).toEqual([]);
    expect(d2.feed("[1;")).toEqual([]);
    expect(d2.feed("5C")[0]).toMatchObject({ key: "right", ctrl: true });
  });

  it("a lone ESC becomes the Esc key after the timeout", async () => {
    const released: InputEvent[] = [];
    const d = new InputDecoder({ onTimeout: (e) => released.push(...e), escapeTimeoutMs: 5 });
    expect(d.feed("\x1b")).toEqual([]);
    await new Promise((r) => setTimeout(r, 30));
    expect(released).toHaveLength(1);
    expect(released[0]).toMatchObject({ type: "key", key: "escape" });
  });

  it("emoji are single char events", () => {
    expect(keys(decodeInput("😀"))).toEqual(["char:😀"]);
    expect(keys(decodeInput("a👨‍👩‍👧b"))).toEqual(["char:a", "char:👨‍👩‍👧", "char:b"]);
  });

  it("detects an unbracketed multi-line paste", () => {
    expect(new InputDecoder().feed("first\rsecond")).toEqual([
      { type: "paste", text: "first\rsecond" },
    ]);
    // Text followed by a final Enter is typing, not a paste.
    expect(keys(new InputDecoder().feed("hi\r"))).toEqual(["char:h", "char:i", "enter:\n"]);
  });

  it("decodes kitty and modifyOtherKeys Ctrl+C as Ctrl+C", () => {
    expect(decodeInput("\x1b[99;5u")[0]).toMatchObject({ key: "char", ctrl: true, text: "c" });
    expect(decodeInput("\x1b[27;5;99~")[0]).toMatchObject({ key: "char", ctrl: true, text: "c" });
  });
});
