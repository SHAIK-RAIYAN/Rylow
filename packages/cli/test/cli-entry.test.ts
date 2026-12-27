import { describe, expect, it } from "vitest";
import { isCliEntryPath } from "../src/cli.js";

describe("CLI entry detection", () => {
  it("runs from the npm/npx/bunx bin link, not only from dist/cli.mjs", () => {
    // npx on Linux started the package through node_modules/.bin/rylow and printed nothing.
    expect(isCliEntryPath("/tmp/x/node_modules/.bin/rylow")).toBe(true);
    expect(isCliEntryPath("C:\\p\\node_modules\\.bin\\rylow.cmd")).toBe(true);
    expect(isCliEntryPath("/usr/local/bin/rylow")).toBe(true);
    expect(isCliEntryPath("/usr/lib/node_modules/@rylow-ai/cli/dist/cli.mjs")).toBe(true);
  });

  it("does not run for other scripts", () => {
    expect(isCliEntryPath("/repo/scripts/my-cli.js")).toBe(false);
    expect(isCliEntryPath("/x/node_modules/.bin/vitest")).toBe(false);
  });
});
