import { describe, expect, it } from "vitest";
import { parseArgs } from "../src/args.js";
import { runModelCommand } from "../src/commands/model.js";

describe("rylow model CLI command (M3-T11)", () => {
  it("rylow model list formats model table", async () => {
    let output = "";
    const io = {
      stdout: {
        write: (str: string) => {
          output += str;
          return true;
        },
      } as unknown as NodeJS.WriteStream,
    };

    const parsed = parseArgs(["model", "list"]);
    const exitCode = await runModelCommand(parsed, io);

    expect(exitCode).toBe(0);
    expect(output).toContain("Available AI Models:");
    expect(output).toContain("anthropic/claude-opus-5-5");
    expect(output).toContain("google/gemini-3.8-flash");
  });

  it("rylow model list --json outputs valid JSON", async () => {
    let output = "";
    const io = {
      stdout: {
        write: (str: string) => {
          output += str;
          return true;
        },
      } as unknown as NodeJS.WriteStream,
    };

    const parsed = parseArgs(["model", "list", "--json"]);
    const exitCode = await runModelCommand(parsed, io);

    expect(exitCode).toBe(0);
    const parsedJson = JSON.parse(output) as unknown[];
    expect(Array.isArray(parsedJson)).toBe(true);
    expect(parsedJson.length).toBeGreaterThan(5);
  });

  it("rylow model info <model-ref> displays model metadata", async () => {
    let output = "";
    const io = {
      stdout: {
        write: (str: string) => {
          output += str;
          return true;
        },
      } as unknown as NodeJS.WriteStream,
    };

    const parsed = parseArgs(["model", "info", "anthropic/claude-opus-5-5"]);
    const exitCode = await runModelCommand(parsed, io);

    expect(exitCode).toBe(0);
    expect(output).toContain("Model: anthropic/claude-opus-5-5");
    expect(output).toContain("Provider:       anthropic");
    expect(output).toContain("Context Window: 1,000,000 tokens");
    expect(output).toContain("Pricing:");
    expect(output).toContain("Input:        $4/M");
    expect(output).toContain("Output:       $20/M");
    expect(output).toContain("Capabilities:");
    expect(output).toContain("Tools:        Supported");
    expect(output).toContain("Prompt Cache: explicit");
  });

  it("rylow model info reports error when ref is missing or unknown", async () => {
    let output = "";
    const io = {
      stdout: {
        write: (str: string) => {
          output += str;
          return true;
        },
      } as unknown as NodeJS.WriteStream,
    };

    const parsedMissing = parseArgs(["model", "info"]);
    const exit1 = await runModelCommand(parsedMissing, io);
    expect(exit1).toBe(1);
    expect(output).toContain("Missing model reference");

    output = "";
    const parsedUnknown = parseArgs(["model", "info", "unknown/ghost"]);
    const exit2 = await runModelCommand(parsedUnknown, io);
    expect(exit2).toBe(1);
    expect(output).toContain("Model 'unknown/ghost' not found in catalog");
  });

  it("local servers that are not running are listed, not failures (CLI-R08)", async () => {
    let output = "";
    const io = {
      stdout: {
        write: (str: string) => {
          output += str;
          return true;
        },
      } as unknown as NodeJS.WriteStream,
      fetchFn: (async () => {
        throw new TypeError("fetch failed");
      }) as unknown as typeof fetch,
    };
    const exitCode = await runModelCommand(parseArgs(["model", "refresh"]), io);
    expect(exitCode).toBe(0);
    expect(output).toContain("not running: ollama");
    expect(output).not.toContain("✗ ollama");
  });

  it("rylow model refresh executes refresh with offline flag", async () => {
    let output = "";
    const io = {
      stdout: {
        write: (str: string) => {
          output += str;
          return true;
        },
      } as unknown as NodeJS.WriteStream,
    };

    const parsed = parseArgs(["model", "refresh", "--offline"]);
    const exitCode = await runModelCommand(parsed, io);

    expect(exitCode).toBe(0);
    expect(output).toContain("Catalog refreshed:");
  });
});
