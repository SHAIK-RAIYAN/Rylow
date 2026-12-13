import { describe, expect, it } from "vitest";
import { lineWidth, splitLineOnNewlines, truncateLine } from "../src/components/utils.js";

describe("truncateLine / splitLineOnNewlines (P05-T02)", () => {
  it("keeps lines that fit and clips wide ones with an ellipsis", () => {
    const fits = [{ text: "abc" }];
    expect(truncateLine(fits, 3)).toBe(fits);
    const clipped = truncateLine(
      [
        { text: "abc", style: "a" },
        { text: "defgh", style: "b" },
      ],
      5,
    );
    expect(clipped).toEqual([
      { text: "abc", style: "a" },
      { text: "d…", style: "b" },
    ]);
    expect(lineWidth(clipped)).toBe(5);
  });

  it("never splits a wide grapheme past the limit", () => {
    const out = truncateLine([{ text: "中中中中" }], 6);
    expect(out).toEqual([{ text: "中中…" }]);
    expect(lineWidth(out)).toBeLessThanOrEqual(6);
  });

  it("keeps SGR codes without counting them as columns", () => {
    const out = truncateLine([{ text: "\x1b[31mredredred\x1b[0m" }], 5);
    expect(out[0]?.text).toBe("\x1b[31mredr…");
  });

  it("splits spans on newlines and drops control characters", () => {
    expect(splitLineOnNewlines([{ text: "a\nb", style: "s" }, { text: "c\x00" }])).toEqual([
      [{ text: "a", style: "s" }],
      [{ text: "b", style: "s" }, { text: "c" }],
    ]);
  });
});
