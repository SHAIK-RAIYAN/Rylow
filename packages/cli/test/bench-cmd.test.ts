import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import type { ParsedArgs } from "../src/args.js";
import type { CliIO } from "../src/cli.js";
import { runBenchCommand } from "../src/commands/bench.js";

function createMockIO(): { io: CliIO; getStdout: () => string; getStderr: () => string } {
  let stdoutBuf = "";
  let stderrBuf = "";

  const io: CliIO = {
    stdout: {
      write(chunk: string | Uint8Array) {
        stdoutBuf += typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);
        return true;
      },
    } as unknown as NodeJS.WriteStream,
    stderr: {
      write(chunk: string | Uint8Array) {
        stderrBuf += typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);
        return true;
      },
    } as unknown as NodeJS.WriteStream,
  };

  return {
    io,
    getStdout: () => stdoutBuf,
    getStderr: () => stderrBuf,
  };
}

describe("CLI 'rylow bench' command (M5-T10)", () => {
  it("rylow bench list prints available benchmark suites", async () => {
    const { io, getStdout } = createMockIO();
    const parsed: ParsedArgs = {
      command: "bench",
      positionals: ["list"],
      flags: {},
    };

    const code = await runBenchCommand(parsed, io);
    expect(code).toBe(0);
    const out = getStdout();
    expect(out).toContain("Available Rylow Benchmark Suites");
    expect(out).toContain("longctx");
    expect(out).toContain("multiagent");
  });

  it("refuses benchmark run on hosted paid model without --allow-paid", async () => {
    const { io, getStderr } = createMockIO();
    const parsed: ParsedArgs = {
      command: "bench",
      positionals: ["longctx"],
      flags: {
        model: "anthropic/claude-3-5-sonnet",
      },
    };

    const code = await runBenchCommand(parsed, io);
    expect(code).toBe(1);
    const err = getStderr();
    expect(err).toContain("Cost Guard Refusal");
    expect(err).toContain("requires explicit '--allow-paid'");
  });

  it("compares baseline and result files using --compare and --baseline", async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-bench-test-"));
    try {
      const baseFile = path.join(tempDir, "base.json");
      const currFile = path.join(tempDir, "curr.json");

      await fs.writeFile(
        baseFile,
        JSON.stringify({
          suite: "longctx",
          metrics: { recallAt10: 1.0, durationMs: 3500 },
        }),
        "utf-8",
      );

      await fs.writeFile(
        currFile,
        JSON.stringify({
          suite: "longctx",
          metrics: { recallAt10: 1.0, durationMs: 3100 },
        }),
        "utf-8",
      );

      const { io, getStdout } = createMockIO();
      const parsed: ParsedArgs = {
        command: "bench",
        positionals: [],
        flags: {
          compare: currFile,
          baseline: baseFile,
        },
      };

      const code = await runBenchCommand(parsed, io);
      expect(code).toBe(0);
      const out = getStdout();
      expect(out).toContain("rylow bench comparison");
      expect(out).toContain("recallAt10");
      expect(out).toContain("🚀 IMPROVED");
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it("executes rylow bench perf and outputs passed performance status", async () => {
    const { io, getStdout } = createMockIO();
    const parsed: ParsedArgs = {
      command: "bench",
      positionals: ["perf"],
      flags: {},
    };

    const code = await runBenchCommand(parsed, io);
    expect(code).toBe(0);
    const out = getStdout();
    expect(out).toContain("=== Rylow Benchmark: perf ===");
    expect(out).toContain("Passed:   ✓ YES");
    expect(out).toContain("P16");
    expect(out).toContain("P15");
  });
});
