import { describe, expect, it } from "vitest";
import {
  PACER_MAX_LAG_MS,
  PACER_PARTIAL_MS,
  StreamPacer,
} from "../src/interactive/stream-pacer.js";

describe("StreamPacer (UX2-M03)", () => {
  it("shows one whole line per tick while the backlog is small", () => {
    const p = new StreamPacer();
    p.push("one\ntwo\nthree\n", 0);
    expect(p.release(10)).toBe("one\n");
    expect(p.release(43)).toBe("two\n");
    expect(p.release(76)).toBe("three\n");
    expect(p.pending).toBe(false);
  });

  it("holds a half-written line until it is old enough, then shows it whole", () => {
    const p = new StreamPacer();
    p.push("Hello wor", 0);
    p.push("ld and more", 20);
    expect(p.release(30)).toBe("");
    expect(p.release(PACER_PARTIAL_MS)).toBe("Hello world and more");
  });

  it("catches up at 8 backlog lines and flushes everything", () => {
    const p = new StreamPacer();
    p.push("a\n".repeat(8), 0);
    expect(p.release(5)).toBe("a\n".repeat(8));
    expect(p.pending).toBe(false);
  });

  it("catches up when the oldest text is 120 ms old", () => {
    const p = new StreamPacer();
    p.push("x\ny\nz\n", 0);
    expect(p.release(120)).toBe("x\ny\nz\n");
  });

  it("stays in catch-up until the backlog is at most 2 lines and 40 ms old", () => {
    const p = new StreamPacer();
    p.push("a\n".repeat(9), 0);
    p.release(1);
    expect(p.inCatchUp).toBe(true);
    // More arrives; a small young backlog ends catch-up and paces again.
    p.push("b\nc\n", 100);
    expect(p.release(110)).toBe("b\n");
    expect(p.inCatchUp).toBe(false);
  });

  it("never holds text longer than 250 ms", () => {
    const p = new StreamPacer();
    p.push("partial without newline", 0);
    expect(p.release(PACER_MAX_LAG_MS)).toBe("partial without newline");
  });

  it("flush returns everything at once and resets", () => {
    const p = new StreamPacer();
    p.push("a\nb", 0);
    p.push("c\n", 5);
    expect(p.flush()).toBe("a\nbc\n");
    expect(p.pending).toBe(false);
    expect(p.flush()).toBe("");
  });

  it("coalesce mode shows everything on every tick", () => {
    const p = new StreamPacer("coalesce");
    p.push("par", 0);
    p.push("tial", 10);
    expect(p.release(30)).toBe("partial");
  });

  it("never loses or reorders text under a random feed", () => {
    const p = new StreamPacer();
    let fed = "";
    let shown = "";
    let t = 0;
    let seed = 7;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    for (let i = 0; i < 400; i++) {
      t += Math.floor(rnd() * 40);
      const piece = `${"w".repeat(Math.floor(rnd() * 12))}${rnd() < 0.3 ? "\n" : ""}`;
      fed += piece;
      p.push(piece, t);
      shown += p.release(t);
    }
    shown += p.flush();
    expect(shown).toBe(fed);
  });
});
