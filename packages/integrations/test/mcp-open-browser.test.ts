import { describe, expect, it, vi } from "vitest";
import { browserCommand, openBrowser } from "../src/mcp/open-browser.js";

describe("B7: opening the sign-in page", () => {
  it("uses a program and an argument list per platform, never a shell string", () => {
    expect(browserCommand("https://a/b?x=1&y=2", "darwin")).toEqual({
      command: "open",
      args: ["https://a/b?x=1&y=2"],
    });
    expect(browserCommand("https://a/", "linux").command).toBe("xdg-open");
    expect(browserCommand("https://a/", "win32")).toEqual({
      command: "rundll32",
      args: ["url.dll,FileProtocolHandler", "https://a/"],
    });
  });

  it("opens only http and https addresses", () => {
    const calls: Array<[string, string[]]> = [];
    const spawnFn = vi.fn((c: string, a: string[]) => {
      calls.push([c, a]);
      return { on: () => {}, unref: () => {} };
    });
    const opts = { platform: "linux" as const, spawnFn: spawnFn as never };
    expect(openBrowser("https://auth.example.com/authorize?a=1&b=2", opts)).toBe(true);
    expect(openBrowser("file:///etc/passwd", opts)).toBe(false);
    expect(openBrowser("javascript:alert(1)", opts)).toBe(false);
    expect(openBrowser("not a url", opts)).toBe(false);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[1]).toEqual(["https://auth.example.com/authorize?a=1&b=2"]);
  });

  it("reports false when the opener cannot start", () => {
    const spawnFn = () => {
      throw new Error("ENOENT");
    };
    expect(openBrowser("https://a/", { spawnFn: spawnFn as never })).toBe(false);
  });
});
