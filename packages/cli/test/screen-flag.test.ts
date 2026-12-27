import { settingsSchema } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import { parseArgs } from "../src/args.js";

describe("--no-alt-screen and ui.screen (UX2-T03)", () => {
  it("--no-alt-screen is a boolean flag that does not swallow the prompt", () => {
    const parsed = parseArgs(["--no-alt-screen", "fix the bug"]);
    expect(parsed.flags["no-alt-screen"]).toBe(true);
    expect(parsed.positionals).toEqual(["fix the bug"]);
  });

  it("ui.screen defaults to fullscreen and accepts inline only", () => {
    expect(settingsSchema.parse({}).ui.screen).toBe("fullscreen");
    expect(settingsSchema.parse({ ui: { screen: "inline" } }).ui.screen).toBe("inline");
    expect(settingsSchema.safeParse({ ui: { screen: "split" } }).success).toBe(false);
  });
});
