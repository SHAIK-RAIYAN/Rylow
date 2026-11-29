import { describe, expect, it, vi } from "vitest";
import { decodeInput, InputDecoder } from "../src/renderer/input.js";

describe("InputDecoder (P05-T06)", () => {
  it("buffers bracketed paste across chunks and emits exactly one paste event", () => {
    const decoder = new InputDecoder();
    const ev1 = decoder.feed("\x1b[200~ab");
    expect(ev1).toEqual([]);

    const ev2 = decoder.feed("c\rd\x1b[201~");
    expect(ev2).toEqual([{ type: "paste", text: "abc\rd" }]);
  });

  it("buffers incomplete CSI escape sequence across chunks", () => {
    const decoder = new InputDecoder();
    const ev1 = decoder.feed("\x1b[");
    expect(ev1).toEqual([]);

    const ev2 = decoder.feed("A");
    expect(ev2).toEqual([
      {
        type: "key",
        key: "up",
        ctrl: false,
        alt: false,
        shift: false,
        meta: false,
        kind: "press",
        text: undefined,
      },
    ]);
  });

  it("iterates emoji as a single char event", () => {
    const events = decodeInput("😀");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "key",
      key: "char",
      text: "😀",
    });
  });

  it("iterates complex emoji graphemes as single char events", () => {
    const events = decodeInput("👨‍👩‍👧");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "key",
      key: "char",
      text: "👨‍👩‍👧",
    });
  });

  it("handles fallback paste detection when chunk contains multiple chars and interior newline", () => {
    const decoder = new InputDecoder();
    const events = decoder.feed("line1\r\nline2");
    expect(events).toEqual([{ type: "paste", text: "line1\r\nline2" }]);
  });

  it("flushes lone escape after 30ms timeout", async () => {
    vi.useFakeTimers();
    try {
      const dispatched: unknown[] = [];
      const decoder = new InputDecoder({
        onEvents: (events) => dispatched.push(...events),
      });

      decoder.feed("\x1b");
      expect(dispatched).toHaveLength(0);

      vi.advanceTimersByTime(35);
      expect(dispatched).toHaveLength(1);
      expect(dispatched[0]).toMatchObject({
        type: "key",
        key: "escape",
      });
      decoder.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
