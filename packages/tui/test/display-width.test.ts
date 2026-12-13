import { describe, expect, it } from "vitest";
import { graphemeWidth, stringWidth, truncateMiddle } from "../src/components/utils.js";

describe("display width (P05-T13)", () => {
  it.each([
    ["a", 1],
    ["中", 2],
    ["✅", 2],
    ["❌", 2],
    ["⚡", 2],
    ["⏳", 2],
    ["⭐", 2],
    ["🫠", 2],
    ["⚠️", 2],
    ["👨‍👩‍👧", 2],
    ["é", 1],
    ["→", 1],
    ["…", 1],
  ])("%s is %i column(s) wide", (g, w) => {
    expect(graphemeWidth(g)).toBe(w);
    expect(stringWidth(g)).toBe(w);
  });

  it("combining marks and lone variation selectors take no columns", () => {
    expect(graphemeWidth("\u0301")).toBe(0);
    expect(graphemeWidth("\ufe0f")).toBe(0);
    expect(stringWidth("e\u0301e\u0301")).toBe(2);
  });

  it("ignores SGR sequences, including colon forms", () => {
    expect(stringWidth("\x1b[38:2::255:0:0mred\x1b[0m")).toBe(3);
  });

  it("truncateMiddle cuts between graphemes and fits the width", () => {
    expect(truncateMiddle("abcdefghij", 5)).toBe("ab…ij");
    const out = truncateMiddle("😀😀😀😀😀😀", 7);
    expect(stringWidth(out)).toBeLessThanOrEqual(7);
    expect(out).toBe("😀…😀😀");
    expect(truncateMiddle("short", 10)).toBe("short");
  });
});
