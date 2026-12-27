import { describe, expect, it } from "vitest";
import { describeToolResult } from "../src/interactive/tool-feedback.js";

describe("card summaries for rendered (plain text) tool results", () => {
  it("read_file", () => {
    expect(describeToolResult("read_file", "a.ts lines 1-5 of 5\n1\tx").summary).toBe("5 lines");
    expect(describeToolResult("read_file", "a.ts lines 10-10 of 30\n10\tx").summary).toBe("1 line");
  });

  it("read_many", () => {
    expect(
      describeToolResult("read_many", "--- a lines 1-1 of 1\n1\tx\n--- b: NOT_FOUND").summary,
    ).toBe("2 files");
  });

  it("glob", () => {
    expect(describeToolResult("glob", "3 file(s)\na\nb\nc").summary).toBe("3 matches");
    expect(
      describeToolResult("glob", "1 file(s) | truncated: use a more specific pattern\na").summary,
    ).toBe("1 match+");
  });

  it("grep files, content and count", () => {
    expect(describeToolResult("grep", "2 result(s)\na.ts\nb.ts").summary).toBe("2 files");
    expect(describeToolResult("grep", "0 result(s) (no matches)").summary).toBe("no matches");
    expect(describeToolResult("grep", "2 result(s)\na.ts:3: x\na.ts:9: y").summary).toBe(
      "2 matches in 1 file",
    );
    expect(describeToolResult("grep", "2 result(s)\na.ts: 30\nb.ts: 2").summary).toBe(
      "32 matches in 2 files",
    );
  });

  it("shell", () => {
    expect(describeToolResult("shell", "exit 0 | 1.2s | sandboxed\nok")).toEqual({
      summary: "exit 0",
    });
    expect(describeToolResult("shell", "exit 2 | 1.2s | unsandboxed\nboom")).toEqual({
      summary: "exit 2",
      summaryIsError: true,
    });
    expect(
      describeToolResult("shell", "timed out | 120.0s | unsandboxed\n...").summaryIsError,
    ).toBe(true);
  });

  it("still reads JSON results", () => {
    expect(
      describeToolResult("read_file", JSON.stringify({ startLine: 1, endLine: 4, totalLines: 9 }))
        .summary,
    ).toBe("4 lines");
  });
});
