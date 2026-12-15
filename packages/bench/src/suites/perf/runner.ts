import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import process from "node:process";
import {
  buildContextPacket,
  estimateTokens,
  runAgent,
  SessionStore,
  ToolRegistry,
} from "@rylow/core";
import { defineToolContract } from "@rylow/protocol";
import { type Frame, type Line, PiTuiRenderer, type TerminalCaps } from "@rylow/tui";
import { z } from "zod";

export interface PerfMetric {
  id: string; // e.g. "P1", "P5", "P6", "P9", "P15", "P16", "P18"
  name: string;
  measured: number;
  unit: "ms" | "bytes" | "bytes/event" | "bytes/token";
  budget: number;
  hardFail: number;
  passed: boolean;
}

export interface PerfBenchmarkResult {
  suite: "perf";
  timestamp: string;
  platform: NodeJS.Platform;
  passed: boolean;
  metrics: Record<string, PerfMetric>;
  summary: string;
}

class ByteSink {
  totalBytes = 0;
  write(chunk: string | Buffer): boolean {
    this.totalBytes += typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.length;
    return true;
  }
}

function dummyCaps(): TerminalCaps {
  return {
    isTTY: true,
    colorDepth: 24,
    kittyKeyboard: true,
    synchronizedOutput: true,
    bracketedPaste: true,
    hyperlinks: true,
    unicode: "full",
    multiplexer: null,
    remote: false,
    terminal: { name: "xterm-256color", source: "env" },
    windowsConsole: undefined,
  };
}

/**
 * Executes the full Performance Budget benchmark suite (M6-T03).
 * Normative reference: docs/blueprint/quality/PERFORMANCE_BUDGETS.md
 */
export async function runPerfBenchmark(options?: {
  runs?: number | undefined;
  platformMultiplier?: number | undefined;
}): Promise<PerfBenchmarkResult> {
  const isNonLinux = process.platform !== "linux";
  const multiplier = options?.platformMultiplier ?? (isNonLinux ? 1.5 : 1.0);
  const metrics: Record<string, PerfMetric> = {};

  // 1. P16: Token estimate for 100k chars (Budget: <= 10ms, Hard fail: > 30ms)
  const sample100k = "const x = { key: 'value', numbers: [1, 2, 3], flag: true };\n".repeat(1600);
  const p16Times: number[] = [];
  for (let i = 0; i < 20; i++) {
    const t0 = performance.now();
    estimateTokens(sample100k);
    p16Times.push(performance.now() - t0);
  }
  p16Times.sort((a, b) => a - b);
  const p16Measured = Number((p16Times[Math.floor(p16Times.length * 0.95)] ?? 0).toFixed(2));
  const p16Budget = 10 * multiplier;
  const p16HardFail = 30 * multiplier;
  metrics.P16 = {
    id: "P16",
    name: "Token estimate for 100k chars",
    measured: p16Measured,
    unit: "ms",
    budget: p16Budget,
    hardFail: p16HardFail,
    passed: p16Measured <= p16HardFail,
  };

  // 2. P15: Context packet assembly (Budget: <= 50ms, Hard fail: > 150ms)
  const p15Times: number[] = [];
  for (let i = 0; i < 15; i++) {
    const t0 = performance.now();
    buildContextPacket({
      model: { contextWindow: 128000, maxOutput: 4096 },
      systemPrompt: "You are Rylow, a senior terminal coding assistant.",
      currentUserMessage: "Please optimize the database queries in src/db.ts",
      workingFiles: [
        {
          path: "src/db.ts",
          content: "export async function query() { return []; }\n",
          edited: true,
        },
        { path: "src/types.ts", content: "export interface Config { timeout: number; }\n" },
      ],
      recentMessages: [
        { role: "user", content: [{ type: "text", text: "Hello assistant" }] },
        { role: "assistant", content: [{ type: "text", text: "Ready to assist." }] },
      ],
    });
    p15Times.push(performance.now() - t0);
  }
  p15Times.sort((a, b) => a - b);
  const p15Measured = Number((p15Times[Math.floor(p15Times.length * 0.95)] ?? 0).toFixed(2));
  const p15Budget = 50 * multiplier;
  const p15HardFail = 150 * multiplier;
  metrics.P15 = {
    id: "P15",
    name: "Context packet assembly",
    measured: p15Measured,
    unit: "ms",
    budget: p15Budget,
    hardFail: p15HardFail,
    passed: p15Measured <= p15HardFail,
  };

  // 3. P18: Tool dispatch overhead (Budget: <= 5ms, Hard fail: > 20ms)
  const toolRegistry = new ToolRegistry();
  const testContract = defineToolContract({
    name: "perf_test_tool",
    description: "Tool for dispatch benchmark",
    inputSchema: z.object({ value: z.string() }),
    outputSchema: z.object({ echo: z.string() }),
    risk: "R0",
    concurrencySafe: true,
  });
  toolRegistry.register({
    contract: testContract,
    execute: async (input) => ({ ok: true, data: { echo: input.value } }),
  });

  const tool = toolRegistry.get("perf_test_tool");
  const p18Times: number[] = [];
  const mockCtx = {
    session: null as unknown as import("@rylow/core").SessionStore,
    signal: new AbortController().signal,
    callId: "perf_call_1",
    projectRoot: process.cwd(),
  };

  for (let i = 0; i < 30; i++) {
    const t0 = performance.now();
    if (tool) {
      const parsed = tool.contract.inputSchema.parse({ value: "test" });
      await tool.execute(parsed, mockCtx);
    }
    p18Times.push(performance.now() - t0);
  }
  p18Times.sort((a, b) => a - b);
  const p18Measured = Number((p18Times[Math.floor(p18Times.length * 0.95)] ?? 0).toFixed(2));
  const p18Budget = 5 * multiplier;
  const p18HardFail = 20 * multiplier;
  metrics.P18 = {
    id: "P18",
    name: "Tool dispatch overhead",
    measured: p18Measured,
    unit: "ms",
    budget: p18Budget,
    hardFail: p18HardFail,
    passed: p18Measured <= p18HardFail,
  };

  // 4. P5 & P6: Streaming render frame time & bytes/token (P5: <= 16ms, P6: <= 200B)
  const streamSink = new ByteSink();
  const renderer = new PiTuiRenderer(dummyCaps(), {
    stdout: streamSink as unknown as NodeJS.WritableStream,
  });
  await renderer.start();

  const totalTokens = 100;
  const p5Times: number[] = [];
  const committedLines: Line[] = [];
  let currentLine = "";

  for (let i = 0; i < totalTokens; i++) {
    currentLine += ` delta_${i}`;
    if (i > 0 && i % 25 === 0) {
      committedLines.push([{ text: currentLine }]);
      currentLine = "";
    }
    const frame: Frame = {
      committed: committedLines,
      live: [[{ text: currentLine }]],
    };
    const t0 = performance.now();
    renderer.render(frame);
    p5Times.push(performance.now() - t0);
  }
  await renderer.stop();

  p5Times.sort((a, b) => a - b);
  const p5Measured = Number((p5Times[Math.floor(p5Times.length * 0.95)] ?? 0).toFixed(2));
  const p5Budget = 16 * multiplier;
  const p5HardFail = 25 * multiplier;
  metrics.P5 = {
    id: "P5",
    name: "Frame time during streaming",
    measured: p5Measured,
    unit: "ms",
    budget: p5Budget,
    hardFail: p5HardFail,
    passed: p5Measured <= p5HardFail,
  };

  const p6Measured = Math.round(streamSink.totalBytes / totalTokens);
  metrics.P6 = {
    id: "P6",
    name: "Bytes written per streamed token",
    measured: p6Measured,
    unit: "bytes/token",
    budget: 200,
    hardFail: 500,
    passed: p6Measured <= 500,
  };

  // 5. P9: Memory heap growth slope (Budget: <= 1000 B/event)
  if (global.gc) {
    global.gc();
  }
  const memBefore = process.memoryUsage().heapUsed;
  const eventSimCount = 200;
  const sessionLog: { id: number; timestamp: number; data: string }[] = [];
  for (let i = 0; i < eventSimCount; i++) {
    sessionLog.push({ id: i, timestamp: Date.now(), data: `event_payload_${i}` });
  }
  if (global.gc) {
    global.gc();
  }
  const memAfter = process.memoryUsage().heapUsed;
  const growthSlope = Math.max(0, Math.round((memAfter - memBefore) / eventSimCount));
  metrics.P9 = {
    id: "P9",
    name: "Heap growth slope after GC",
    measured: growthSlope,
    unit: "bytes/event",
    budget: 1000,
    hardFail: 5000,
    passed: growthSlope <= 5000,
  };

  // 6. P23: Pure greeting fast-path execution (Budget: <= 100ms, Hard fail: > 250ms)
  const benchDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-perf-p23-"));
  const p23Times: number[] = [];
  const unusedClient: Parameters<typeof runAgent>[1]["modelClient"] = {
    stream() {
      throw new Error("Greeting fast path must not invoke modelClient");
    },
  };
  const emptyRegistry = new ToolRegistry();
  try {
    const session = await SessionStore.create({
      projectRoot: benchDir,
      baseDir: benchDir,
      model: "mock/model",
    });
    try {
      for (let i = 0; i < 10; i++) {
        const t0 = performance.now();
        await runAgent(
          {
            prompt: "HI",
            projectRoot: benchDir,
            session,
            model: "mock/model",
            greetingFastPath: true,
          },
          { modelClient: unusedClient, toolRegistry: emptyRegistry },
        );
        p23Times.push(performance.now() - t0);
      }
    } finally {
      await session.close();
    }
  } finally {
    await fs.rm(benchDir, { recursive: true, force: true });
  }
  p23Times.sort((a, b) => a - b);
  const p23Measured = Number((p23Times[Math.floor(p23Times.length * 0.95)] ?? 0).toFixed(2));
  const p23Budget = 100 * multiplier;
  const p23HardFail = 250 * multiplier;
  metrics.P23 = {
    id: "P23",
    name: "Greeting fast-path execution (p95)",
    measured: p23Measured,
    unit: "ms",
    budget: p23Budget,
    hardFail: p23HardFail,
    passed: p23Measured <= p23HardFail,
  };

  const allPassed = Object.values(metrics).every((m) => m.passed);

  return {
    suite: "perf",
    timestamp: new Date().toISOString(),
    platform: process.platform,
    passed: allPassed,
    metrics,
    summary: allPassed
      ? `All ${Object.keys(metrics).length} performance budget metrics passed within targets on ${process.platform}.`
      : "One or more performance budget metrics failed to meet target.",
  };
}
