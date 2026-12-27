import { describe, expect, it } from "vitest";
import { type CliIO, runCli } from "../src/cli.js";

function createMockIo(): {
  io: CliIO;
  getOutput: () => string;
  getErrorOutput: () => string;
} {
  let output = "";
  let errOutput = "";
  return {
    io: {
      stdout: {
        write: (str: string | Uint8Array) => {
          output += typeof str === "string" ? str : Buffer.from(str).toString();
          return true;
        },
      } as unknown as NodeJS.WriteStream,
      stderr: {
        write: (str: string | Uint8Array) => {
          errOutput += typeof str === "string" ? str : Buffer.from(str).toString();
          return true;
        },
      } as unknown as NodeJS.WriteStream,
    },
    getOutput: () => output,
    getErrorOutput: () => errOutput,
  };
}

describe("CLI Shell Completion (M3-T16)", () => {
  it("generates valid Bash completion script for 'rylow completion bash'", async () => {
    const { io, getOutput } = createMockIo();

    const code = await runCli(["completion", "bash"], io);
    expect(code).toBe(0);

    const script = getOutput();
    expect(script).toContain("# Bash completion for Rylow");
    expect(script).toContain("complete -F _rylow_completions rylow");
    expect(script).toContain("rylow __complete");
  });

  it("generates valid Zsh completion script for 'rylow completion zsh'", async () => {
    const { io, getOutput } = createMockIo();

    const code = await runCli(["completion", "zsh"], io);
    expect(code).toBe(0);

    const script = getOutput();
    expect(script).toContain("#compdef rylow");
    expect(script).toContain("_describe 'rylow' completions");
  });

  it("generates valid Fish completion script for 'rylow completion fish'", async () => {
    const { io, getOutput } = createMockIo();

    const code = await runCli(["completion", "fish"], io);
    expect(code).toBe(0);

    const script = getOutput();
    expect(script).toContain("complete -c rylow");
    expect(script).toContain("commandline -cop");
  });

  it("generates valid PowerShell completion script for 'rylow completion powershell'", async () => {
    const { io, getOutput } = createMockIo();

    const code = await runCli(["completion", "powershell"], io);
    expect(code).toBe(0);

    const script = getOutput();
    expect(script).toContain("Register-ArgumentCompleter -Native -CommandName rylow");
    expect(script).toContain("System.Management.Automation.CompletionResult");
  });

  it("returns error for unsupported or missing shell", async () => {
    const { io, getErrorOutput } = createMockIo();

    const code = await runCli(["completion", "invalid_shell"], io);
    expect(code).toBe(1);
    expect(getErrorOutput()).toContain("Error: Missing or unsupported shell 'invalid_shell'");
  });

  describe("Hidden `rylow __complete` latency and accuracy", () => {
    it("completes top-level commands in under 100 ms", async () => {
      const { io, getOutput } = createMockIo();

      const t0 = performance.now();
      const code = await runCli(["__complete"], io);
      const latencyMs = performance.now() - t0;

      expect(code).toBe(0);
      expect(latencyMs).toBeLessThan(100);

      const completions = getOutput().trim().split("\n");
      expect(completions).toContain("auth");
      expect(completions).toContain("provider");
      expect(completions).toContain("model");
      expect(completions).toContain("completion");
    });

    it("completes subcommands for 'provider'", async () => {
      const { io, getOutput } = createMockIo();

      const code = await runCli(["__complete", "provider"], io);
      expect(code).toBe(0);

      const completions = getOutput().trim().split("\n");
      expect(completions).toContain("list");
      expect(completions).toContain("show");
      expect(completions).toContain("test");
      expect(completions).toContain("add");
      expect(completions).toContain("remove");
    });

    it("completes provider IDs for 'provider test'", async () => {
      const { io, getOutput } = createMockIo();

      const code = await runCli(["__complete", "provider", "test"], io);
      expect(code).toBe(0);

      const completions = getOutput().trim().split("\n");
      expect(completions).toContain("openai");
      expect(completions).toContain("anthropic");
      expect(completions).toContain("google");
      expect(completions).toContain("ollama");
    });

    it("completes model refs for 'model info'", async () => {
      const { io, getOutput } = createMockIo();

      const code = await runCli(["__complete", "model", "info"], io);
      expect(code).toBe(0);

      const completions = getOutput().trim().split("\n");
      expect(completions.some((c) => c.startsWith("anthropic/"))).toBe(true);
      expect(completions.some((c) => c.startsWith("google/"))).toBe(true);
    });
  });
});

describe("completion with a partly typed word", () => {
  it("completes a command prefix and a subcommand prefix", async () => {
    const { getCompletions } = await import("../src/commands/completion.js");
    expect(getCompletions(["aut"])).toEqual(["auth"]);
    expect(getCompletions(["provider", "te"])).toEqual(["test"]);
    expect(getCompletions(["provider", ""])).toContain("list");
  });
});
