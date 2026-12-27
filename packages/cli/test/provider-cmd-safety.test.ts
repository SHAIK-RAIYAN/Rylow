import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type CliIO, runCli } from "../src/cli.js";
import { isLoopbackUrl, redactUrl } from "../src/commands/provider.js";

function mockIo(): { io: CliIO; out: () => string; err: () => string } {
  let out = "";
  let err = "";
  const append = (which: "out" | "err", text: string): boolean => {
    if (which === "out") out += text;
    else err += text;
    return true;
  };
  return {
    io: {
      stdout: { write: (s: string) => append("out", s) } as unknown as NodeJS.WriteStream,
      stderr: { write: (s: string) => append("err", s) } as unknown as NodeJS.WriteStream,
    },
    out: () => out,
    err: () => err,
  };
}

describe("provider command safety", () => {
  let home: string;
  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-pcs-"));
    vi.stubEnv("RYLOW_HOME", home);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(home, { recursive: true, force: true });
  });

  it("redactUrl drops credentials and query strings", () => {
    expect(redactUrl("https://user:pw@api.example.com/v1?key=SECRET#x")).toBe(
      "https://api.example.com/v1",
    );
  });

  it("isLoopbackUrl judges the host, not substrings or ids", () => {
    expect(isLoopbackUrl("http://localhost:11434/v1")).toBe(true);
    expect(isLoopbackUrl("http://[::1]:8080")).toBe(true);
    expect(isLoopbackUrl("http://127.0.0.1:1234")).toBe(true);
    expect(isLoopbackUrl("https://localhost.evil.com/v1")).toBe(false);
    expect(isLoopbackUrl("https://api.example.com/127.0.0.1")).toBe(false);
  });

  it("refuses custom ids whose environment variable would be sent to the custom URL", async () => {
    const { io, err } = mockIo();
    const code = await runCli(
      [
        "provider",
        "add",
        "github",
        "--family",
        "openai-chat",
        "--base-url",
        "https://x.example.com/v1",
      ],
      io,
    );
    expect(code).toBe(1);
    expect(err()).toContain("reserved");
  });

  it("a value flag with no value is an error, not a boolean saved as a value", async () => {
    const { io, err } = mockIo();
    const code = await runCli(
      [
        "provider",
        "add",
        "mine",
        "--family",
        "openai-chat",
        "--base-url",
        "http://localhost:1/v1",
        "--num-ctx",
      ],
      io,
    );
    expect(code).toBe(1);
    expect(err()).toContain("--num-ctx needs a value");
  });

  it("re-adding a provider replaces the entry, and a remote one without a key var is bearer", async () => {
    const add = async (extra: string[]) => {
      const { io } = mockIo();
      return runCli(
        [
          "provider",
          "add",
          "mine",
          "--family",
          "openai-chat",
          "--base-url",
          "https://api.example.com/v1",
          ...extra,
        ],
        io,
      );
    };
    expect(await add(["--api-key-env", "MINE_KEY", "--default-model", "m1"])).toBe(0);
    expect(await add([])).toBe(0);
    const saved = JSON.parse(await fs.readFile(path.join(home, "settings.json"), "utf8")) as {
      providers: { mine: Record<string, unknown> };
    };
    expect(saved.providers.mine.apiKeyEnv).toBeUndefined();
    expect(saved.providers.mine.defaultModel).toBeUndefined();
    expect(saved.providers.mine.authType).toBe("bearer");
  });

  it("remove does not treat inherited object names as saved providers", async () => {
    const { io, err } = mockIo();
    const code = await runCli(["provider", "remove", "toString"], io);
    expect(code).toBe(1);
    expect(err()).toContain("not found");
  });
});
