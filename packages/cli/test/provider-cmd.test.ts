import { describe, expect, it } from "vitest";
import { type CliIO, runCli } from "../src/cli.js";

function createMockIo(): { io: CliIO; getOutput: () => string } {
  let output = "";
  return {
    io: {
      stdout: {
        write: (str: string | Uint8Array) => {
          output += typeof str === "string" ? str : Buffer.from(str).toString();
          return true;
        },
      } as unknown as NodeJS.WriteStream,
    },
    getOutput: () => output,
  };
}

describe("CLI provider command (M1-T03)", () => {
  it("outputs formatted provider list table for 'rylow provider list'", async () => {
    const { io, getOutput } = createMockIo();

    const code = await runCli(["provider", "list"], io);
    expect(code).toBe(0);

    const output = getOutput();
    expect(output).toContain("Configured AI Providers:");
    expect(output).toContain("ollama");
    expect(output).toContain("openai");
    expect(output).toContain("openrouter");
  });

  it("outputs valid JSON provider list for 'rylow provider list --json'", async () => {
    const { io, getOutput } = createMockIo();

    const code = await runCli(["provider", "list", "--json"], io);
    expect(code).toBe(0);

    const parsed = JSON.parse(getOutput()) as Array<{ id: string }>;
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed.some((p) => p.id === "ollama")).toBe(true);
    expect(parsed.some((p) => p.id === "openai")).toBe(true);
  });

  it("handles invalid subcommands gracefully", async () => {
    const { io, getOutput } = createMockIo();

    const code = await runCli(["provider", "unknown"], io);
    expect(code).toBe(1);
    expect(getOutput()).toContain("Unknown provider subcommand");
  });
});
